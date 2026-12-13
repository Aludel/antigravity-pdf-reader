# PDF Initialization Rubric Examples & Rejection Debugging

Use these worked examples to calibrate proposal quality and diagnose `rejected` increments during `pdf_graph_batch` runs.

---

## 1. Worked Good vs. Bad Proposals

### A. STEM Textbook (`extract` phase)
Suppose `pages` contains:
> Page 42: `"梯度是指由各个偏导数组成的向量，记作 ∇f(x)。在梯度下降法（Gradient Descent）中，参数沿着负梯度方向迭代更新，以逐步减小损失函数。例如在房价预测中，我们可以用它拟合线性回归权重。"`

**Good proposal** (concise, canonical names, bilingual alias, exact verbatim quotes, real dependency, skips passing toy example):
```json
{
  "nodes": [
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
      "quote": "参数沿着负梯度方向迭代更新，以逐步减小损失函数。"
    }
  ],
  "edges": [
    {
      "source": "梯度",
      "target": "梯度下降",
      "relation": "requires",
      "weight": 3,
      "reason": "梯度下降依赖负梯度方向确定参数更新步进方向",
      "page": 42,
      "quote": "参数沿着负梯度方向迭代更新，以逐步减小损失函数。"
    }
  ]
}
```

**Bad patterns to avoid**:
- Extracting `"房价预测"` as a node (passing example, not an independently teachable core concept).
- Emitting `"origin": "supplement"` for `"偏导数"` (backend rejects `"supplement"`; instead report `"偏导数"` under external prerequisite recommendations in the final report if the book never defines it).
- Paraphrasing `"quote": "梯度是偏导数组成的向量"` (dropped `"是指由各个"` → fails contiguous substring check → silently rejected!).
- Adding `"梯度下降" requires "梯度"` as well (creates a `requires` cycle → rolls back the user's entire save!).

---

### B. Research Paper (`extract` phase)
Suppose an English paper defines a baseline, a proposed method, and a scoped empirical finding on page 5:
- `"concept"`: Core problem/formulation term (e.g., `"Catastrophic Forgetting"`).
- `"method"`: Proposed method or named baseline (e.g., `"Elastic Weight Consolidation"`, `aliases: "EWC"`).
- `"author"`: Scoped empirical thesis (e.g., `"EWC preserves prior-task accuracy under sequential RL"` with explicit scope/conditions in `summary`, never stated as an unconditional universal law).
- `"contrasts"`: Explicit trade-off or performance comparison against a named baseline supported by a quote on that page.

---

### C. Cross-Section `review` Phase
Suppose `phase == "review"` sends:
```json
[
  {"page": 12, "name": "链式法则", "text": "复合函数求导满足链式法则 dy/dx = (dy/du)(du/dx)。"},
  {"page": 118, "name": "反向传播", "text": "反向传播利用链式法则从输出层逐层回传误差以计算各层权重梯度。"}
]
```

**Good review submission** (`nodes` is strictly `[]`; `page` and `quote` are copied verbatim from the review batch's `pages` array):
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

**Common `review` failure**: Quoting full-page text remembered from an earlier `extract` step instead of a substring from the current `review` batch's `text` fields → rejected because `review` batches validate quotes ONLY against the `pages` sent in that `review` packet.

---

## 2. Fast `rejected` Count Debugging Table

If `rejected` increases after calling `pdf_graph_batch`, check these causes in order:

| Symptom / Cause | Backend Check in `server/pdf_graph.py` | Fix |
| :--- | :--- | :--- |
| Quote edited or truncated with `...` | `"".join(quote.split()) in "".join(p["text"].split())` | Copy a **strict contiguous substring** verbatim from `p["text"]`, keeping original punctuation and OCR typos intact. |
| Quote too long | `len(quote) <= 240` (including spaces) | Keep every `quote` between 20 and 160 characters. |
| Printed page used instead of physical page | `p["page"] == obj["page"]` and `type(page) is int` | Always use the exact integer `p["page"]` from the current batch's `pages` array. |
| Invalid `origin` (e.g. `"supplement"`, `"definition"`) | `origin in ("concept", "method", "author")` | Use only `"concept"`, `"method"`, or `"author"`; put missing external prerequisites in the final report. |
| Edge references unknown node name | `names.get(_key(source))` and `names.get(_key(target))` | Ensure both endpoints exist in `names`, an earlier batch, this batch's accepted `nodes`, or the saved map, and `source != target`. |
| Non-integer `weight` or empty `reason` | `type(weight) is int and 1 <= weight <= 3` and `1 <= len(reason) <= 200` | Pass JSON integer `1`, `2`, or `3` and a concise non-empty `reason`. |
| Node submitted during `review` phase | `job["phase"] != "extract"` | Always send `"nodes": []` whenever `phase == "review"`. |
| Proposal dropped by error (`PdfError`) | `len(nodes) > 8` or `len(edges) > 10` | Trim to at most 8 nodes and 10 edges per batch and resubmit the same `step`. |
