# PDF Initialization Rubric Examples & Rejection Debugging

Use these worked examples to calibrate proposal quality and diagnose `batch_rejected` messages during `pdf_graph_batch` runs.

---

## 1. Worked Good vs. Bad Proposals

### A. STEM Textbook with External Prerequisite (`extract` phase)
Suppose `pages` contains:
> Page 42: `"梯度是指由各个偏导数组成的向量，记作 ∇f(x)。在梯度下降法（Gradient Descent）中，参数沿着负梯度方向迭代更新，并借助链式法则高效计算复合损失的梯度。例如在房价预测中，我们可以用它拟合线性回归权重。"`
*(Assume this textbook never defines "链式法则" itself, treating it as calculus background.)*

**Good proposal** (canonical in-book nodes, optional external `supplement` with `page: 0, quote: ""`, verbatim in-book quote on every edge, skips passing toy example):
```json
{
  "nodes": [
    {
      "name": "链式法则",
      "origin": "supplement",
      "aliases": "Chain Rule",
      "summary": "微积分前置知识：复合函数求导法则 dy/dx = (dy/du)(du/dx)，用于逐层传递导数。",
      "page": 0,
      "quote": ""
    },
    {
      "name": "梯度",
      "origin": "concept",
      "aliases": "gradient, ∇f(x)",
      "summary": "由函数各个偏导数组成的向量，指示函数值增长最快的方向。",
      "page": 42,
      "quote": "梯度是指由各个偏导数组成的向量，记作 ∇f(x)。"
    },
    {
      "name": "梯度下降",
      "origin": "method",
      "aliases": "梯度下降法, Gradient Descent",
      "summary": "沿负梯度方向迭代更新参数以最小化损失函数的优化方法。",
      "page": 42,
      "quote": "参数沿着负梯度方向迭代更新，并借助链式法则高效计算复合损失的梯度。"
    }
  ],
  "edges": [
    {
      "source": "链式法则",
      "target": "梯度下降",
      "relation": "requires",
      "weight": 3,
      "reason": "文中明确指出需借助链式法则计算复合损失梯度",
      "page": 42,
      "quote": "并借助链式法则高效计算复合损失的梯度。"
    },
    {
      "source": "梯度",
      "target": "梯度下降",
      "relation": "requires",
      "weight": 3,
      "reason": "梯度下降依赖负梯度方向确定参数更新步进方向",
      "page": 42,
      "quote": "参数沿着负梯度方向迭代更新"
    }
  ]
}
```

**Bad patterns to avoid**:
- Extracting `"房价预测"` as a node (passing example, not an independently teachable core concept).
- Giving a `"supplement"` node a fake `page: 42` or non-empty `quote` (rejected as `invalid_supplement`; supplements MUST use `page: 0, quote: ""` and a meaningful `summary >= 8 chars`).
- Paraphrasing `"quote": "梯度是偏导数组成的向量"` (dropped `"是指由各个"` → fails contiguous substring check → `unverified_quote`).
- Adding `"梯度下降" requires "梯度"` as well (rejected immediately as `requires_cycle: 梯度下降 -> 梯度`).

---

### B. Research Paper (`extract` phase)
- `"concept"`: Core problem/formulation term (e.g., `"Catastrophic Forgetting"`).
- `"method"`: Proposed method or named baseline (e.g., `"Elastic Weight Consolidation"`, `aliases: "EWC"`).
- `"author"`: Scoped empirical thesis (e.g., `"EWC preserves prior-task accuracy under sequential RL"` with explicit scope/conditions in `summary`, never stated as an unconditional universal law).
- `"contrasts"`: Explicit trade-off or performance comparison against a named baseline supported by a verbatim quote on that page.

---

### C. Cross-Section `review` Phase (With `origin` & `summary`)
Suppose `phase == "review"` sends:
```json
[
  {
    "page": 0,
    "name": "链式法则",
    "origin": "supplement",
    "summary": "微积分前置知识：复合函数求导法则 dy/dx = (dy/du)(du/dx)。",
    "text": ""
  },
  {
    "page": 118,
    "name": "反向传播",
    "origin": "method",
    "summary": "从输出层逐层回传误差计算各层权重梯度的算法。",
    "text": "反向传播利用链式法则从输出层逐层回传误差以计算各层权重梯度。"
  }
]
```

**Good review submission** (`nodes` is strictly `[]`; uses `summary` + `origin` to spot the dependency, and cites the **in-book** `page: 118` and verbatim `text` from this review batch):
```json
{
  "nodes": [],
  "edges": [
    {
      "source": "链式法则",
      "target": "反向传播",
      "relation": "requires",
      "weight": 3,
      "reason": "反向传播逐层回传误差求梯度直接依赖链式法则",
      "page": 118,
      "quote": "反向传播利用链式法则从输出层逐层回传误差以计算各层权重梯度。"
    }
  ]
}
```

**Common `review` failures**:
- Quoting full-page text remembered from an earlier `extract` step instead of a substring from the current `review` batch's `text` fields → rejected (`unverified_edge_quote`).
- Citing `page: 0` from a `"supplement"` entry on an edge → rejected (`unverified_edge_quote`; edges must always cite an in-book `page > 0` and verbatim quote).

---

## 2. Fast `batch_rejected` Debugging Table

Whenever `pdf_graph_batch` returns `batch_rejected`, match the prefix immediately:

| `batch_rejected` Prefix | Backend Cause in `server/pdf_graph.py` | Fix |
| :--- | :--- | :--- |
| `unverified_quote` / `unverified_edge_quote` | `page <= 0`, wrong physical page int, quote > 240 chars, or edited/paraphrased quote | Copy a **strict contiguous substring** (20–160 chars) verbatim from `p["text"]` at exact integer `p["page"] > 0`, keeping original punctuation & OCR spelling intact. |
| `requires_cycle` | Directed `requires` edge closes a cycle with staged or already-saved `requires` edges | Reverse direction only if truly opposite; if mutually dependent, use `"related"` or `"contrasts"` instead of `"requires"`. |
| `invalid_supplement` | `origin="supplement"` has `len(summary) < 8`, `page != 0`, or non-empty `quote` | Set `page: 0`, `quote: ""`, and write a clear explanation in `summary` (>= 8 chars). |
| `invalid_node` | Empty `name`, `len(name) > 100`, or invalid `origin` | Use non-empty `name <= 100` chars and `origin` in `concept \| method \| author \| supplement`. |
| `unknown_endpoint` | `source` or `target` not found in `names`, earlier batches, this batch's accepted `nodes`, or saved map; or `source == target` | Reuse exact canonical node names from `names` or this batch's accepted `nodes`. |
| `invalid_edge_fields` | Invalid `relation`, non-int `weight` outside `1..3`, or empty/`>200` `reason` | Pass JSON integer `1`, `2`, or `3` and concise non-empty `reason <= 200` chars. |
| `node_in_review` | Submitted non-empty `nodes` when `phase == "review"` | Always submit `"nodes": []` during `review`. |
| `PdfError: Reduce to 8 concepts and 10 links` | `len(nodes) > 8` or `len(edges) > 10` | Trim to at most 8 nodes and 10 edges and resubmit the same `step`. |
