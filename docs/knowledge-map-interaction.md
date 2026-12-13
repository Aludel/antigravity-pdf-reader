# Knowledge map: manual editing and Agent assistance

## Create and edit

- **New** opens a centered editor. The title is enough to create a card tied to the current PDF page; details and source fields are optional.
- Click a star to edit that card in the same editor. Close an unchanged card without writing; save edits explicitly. Pan, drag and zoom remain canvas interactions. Keyboard focus provides the same preview as hover.
- **Rollback one stage** moves *Reviewed → Learned → Not studied*. It is independent of mention count and does not delete the card, its connections, or its sources. Each write checks the edition, graph revision and expected stage. A manual rollback invalidates assessments that would recreate the reverted progress.

## Draw connections

**Link → line style → start star → end star**. Choosing the end star submits the link without a separate save step. The same controls work with pointer, touch, and keyboard. Escape cancels before submission; after a successful save, use **Undo link**. To reverse a saved link or add an optional note, open either card and choose **Edit link**.

| Line type | Meaning | Direction |
| --- | --- | --- |
| Prerequisite | The first concept is needed before the second | First → second |
| Application | A method or idea is used in the second concept | First → second |
| Related | Concepts have a useful connection | Neither |
| Contrast | Concepts differ in a meaningful way | Neither |

Links are visually distinct without relying on hue. The graph should remain legible at rest and predictable when dragging a star. Suppressed labels do not remove accessible names; hover and keyboard focus show card information and highlight direct neighbors.

## Books without an outline

Prefer the PDF's embedded bookmarks. When it has none, provide physical page ranges and navigation without inventing chapter names. The reader can initialize a map for a user-selected range. Scanned pages can use the separately offered OCR path; no recognition or Agent request runs merely because bookmarks are missing.

## Agent boundary

Manual creation, editing, linking and navigation do not call a model. Agent assistance requires an explicit action, a known recipient or a clearly labeled manual handoff, and a frozen context. The reader validates and previews returned suggestions before writing them. OCR is a separate extraction step: this change does not configure an external OCR service or change the existing OCR providers.
