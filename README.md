<div align="center">
  <img src="assets/omnikit-plugin.svg" alt="OmniKit Logo" width="128" height="128" />

  # OmniKit

  <p>A modular toolkit plugin for SiYuan Note</p>

  <p>
    <a href="https://github.com/Forgo7ten/siyuan-plugin-omnikit/releases"><img src="https://img.shields.io/badge/Release-v0.4.0-blue.svg?style=flat-square" alt="Release" /></a>
    <a href="https://b3log.org/siyuan/"><img src="https://img.shields.io/badge/SiYuan-%E2%89%A53.8.4-6c5ce7.svg?style=flat-square" alt="SiYuan Support" /></a>
  </p>

  <p>
    <b>English</b> • <a href="README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="#overview">Overview</a> •
    <a href="#features">Features</a> •
    <a href="#usage--settings">Usage & Settings</a> •
    <a href="#safety-mechanisms">Safety</a> •
    <a href="#installation">Installation</a> •
    <a href="#development">Development</a>
  </p>
</div>

---

# Overview

**OmniKit** is a modular toolkit plugin for [SiYuan Note](https://b3log.org/siyuan/) providing automatic hyperlink titles, image compression, remote image localization, side-by-side document diff comparison, child document sorting & organization, broken reference health checks, and quick menu utilities such as batch document edit locking. Each module operates independently and can be toggled on or off in the settings panel.

---

# Features

## 1. Titled Link

Asynchronously fetches webpage titles in the background and populates hyperlink anchor text when URLs are pasted in the editor.

- **Automatic Title Fetching**: When pasting a single URL, multi-URL text paragraphs, or rich-text links (`http://` / `https://` links converted by SiYuan or carried by rich-text clipboard without custom anchor text), the plugin asynchronously fetches the webpage `<title>` in the background and fills the link anchor text.
- **Preserves Custom Text & Selection Intent**: Existing titled Markdown/rich-text links (e.g. `[title](url)`) and manually edited link text are never overwritten. Pasting a single bare URL over a non-empty text selection preserves the selected text as anchor text and skips auto-fetching; replacing a selection with a text paragraph containing URLs processes the newly inserted links normally.
- **Static File Link Detection**: Links pointing to common non-web files (such as `.pdf`, `.zip`, `.exe`, etc.) extract and decode filenames directly from the URL without making network requests.
- **Context Menu Actions**:
  - Right-click an individual link and choose `[OmniKit] Fetch link title` to manually trigger re-fetching;
  - Right-click a block icon and choose `[OmniKit] Fetch link titles (N)` to process all HTTP/HTTPS hyperlinks in the block.
- **Undo Support**: When the original editor remains active, title insertion uses SiYuan's native editor transaction and can be undone with `Ctrl+Z`; background kernel write-back after closing the editor is not guaranteed to enter the editor undo stack.

## 2. Image Compressor & Localization

Converts images into WebP format and downloads remote image URLs into local workspace assets.

- **Automatic Compression for New Images**: Newly pasted or dropped images are compressed into WebP in the background. Can be configured to run globally or restricted to an allowlist of specific documents, with quick checkbox toggles (`Auto-compress whitelist for this document`) available from the file tree, document title bar, and top-bar menu independently of the global switch.
- **Manual Single Image Compression & Preview**:
  - Right-click an image in the editor and choose `[OmniKit] Compress this image` for immediate conversion;
  - Choose `[OmniKit] Compress…` to open a fine-tuning dialog supporting fixed-quality encoding, MS-SSIM smart optimization, and proportional percentage scaling (10%–100%), allowing direct compression or side-by-side visual and file-size preview before saving as an asset only or replacing the document reference.
- **Document Batch Compression**: Right-click a document node in the file tree, on the document title bar (`[OmniKit] Compress all images in this document`), or select **Compress all images in this document** from the top-bar menu, then confirm in the prompt dialog to batch-process all images in the document.
- **Remote Image Localization**: Detects newly inserted external HTTP/HTTPS images in authorized documents and downloads them into the local `assets/` directory.
- **Records Dock & Reference Revert**:
  - Open the OmniKit Dock in the sidebar to view the mapping between originals and their latest compressed WebP along with asset statuses;
  - Jump to and highlight corresponding image blocks in the editor;
  - Revert document references back to original images at any time.

## 3. Document Diff

Compares content and semantic differences between any two distinct documents side-by-side in SiYuan's native split editors while keeping both panes natively editable (supported on desktop client, detached desktop windows, and desktop browser).

- **Three Launch Entry Points**:
  - **Conflict Copy Comparison**: For documents ending with SiYuan's conflict suffix ` (Conflicted YYYY-MM-DD HH:mm:ss)`, choose `[OmniKit] Compare with original document` (matches the unique sibling with the exact base title in the same notebook and parent folder, or opens a document picker when ambiguous/absent) or `[OmniKit] Choose document to compare…` from the document title menu or single-selection file tree menu;
  - **Visible Split Panes**: Select **Compare visible left/right documents** from the OmniKit top-bar menu to compare two side-by-side editors already open in the workspace;
  - **File Tree Dual Selection**: Select two distinct documents in the file tree and right-click `[OmniKit] Compare document differences` to open them in a native left/right split and start comparison.
- **Block-ID-Neutral Full-Block Highlighting**: Aligns blocks across text, headings/lists/tasks/mindmaps/tabs/superblocks/callouts, images, code and diagram blocks (Mermaid / ECharts, etc.), tables, math, audio/video/IFrame/widgets, HTML blocks, query embeds, AttributeView databases, and normalized internal block references rather than block IDs. Uses `CSS.highlights` and external read-only overlays with SiYuan's native diff theme variables without mutating document DOM or undo history.
- **Live Editing & Assisted Navigation**: Provides a draggable floating toolbar with document identity labels, credibility status, category filter chips (All / Left-only / Right-only / Modified / Needs review), previous/next navigation across virtualized sections, content-anchored synchronized scrolling, in-place left/right pane swapping, and debounced recomputation (~400 ms) after edits.

## 4. Child Document Sorter & Organizer

Moves referenced or database-bound documents into child document paths and sorts child documents according to document flow and AttributeView primary keys.

- **Unified Document Flow & Database Primary Keys**: Scans block references (`block-ref`) and AttributeView database blocks (`NodeAttributeView`) in top-to-bottom document order, expanding non-detached document primary keys across Table, List, Calendar, Gallery, Kanban, and visible grouped views.
- **Move & Direct Child Sorting**: Supports moving external referenced/bound documents into direct child paths (including bottom-up flattening of nested external documents and notebook-document `boxDoc` compatibility) or sorting existing direct child documents without moving external files, with ancestor cycle prevention and document-level custom sort mode (`setDocSortMode = 6`) reconciliation.
- **Block-Bound Auto Move & Sort**: Toggle `Auto move & sort` on an entire document, an individual database block, or a container/reference block; edits, row reordering, view/group/sort updates, or newly added primary-key documents automatically move and re-sort child documents in the background.

## 5. Quick Tools

Collects lightweight, zero-config menu utilities that can be individually enabled or disabled in the settings panel.

- **Batch Lock/Unlock Document Editing**: Select one or multiple documents (`Ctrl` / `Shift`) in the document tree and open the context menu to batch lock or unlock editing via `[OmniKit] Lock Editing` / `[OmniKit] Unlock Editing` (with padlock icon and checkbox indicator: shows `Lock Editing` when any selected document is unlocked, and `Unlock Editing` only when all selected documents are locked), automatically verifying post-write kernel state and syncing open editor tabs in real time.

## 6. Link Health

Scans internal references across the current document, a specific notebook, or all open notebooks to locate broken targets and safely unwrap broken inline links into plain text.

- **Three Scopes & Zero Code-Block False Positives**: Switch between **Current document**, **Specific notebook**, and **All open notebooks** in the OmniKit Dock (or launch directly from the top-bar **Check broken references** action and document title / single-document tree `[OmniKit] Check broken references in document` menu). Detects broken inline block references (`((id 'anchor'))`), missing or malformed `siyuan://` links, broken query embeds, and broken database cell references using authoritative kernel existence checks (`/api/block/checkBlocksExist`) and live block DOM parsing (excluding code blocks and inline code, while supporting unlocked encrypted notebooks in document and notebook scopes).
- **Jump Navigation, Safe Plain-Text Conversion & Markdown Reports**: Click any item to jump to and highlight its source block; convert broken inline block references and `siyuan://` links individually or in batch into plain text while preserving anchor text and combined inline formatting marks (with native `Ctrl+Z` undo in active editors), or copy a document-grouped Markdown inspection report.

---

# Usage & Settings

1. Click the OmniKit icon in the SiYuan top bar and select **OmniKit settings**;
2. General settings, feature toggles, and feature-specific options are edited as a unified draft and saved or reset (`Restore defaults` / `Save settings`) from the single floating bar at the bottom of the settings dialog;
3. Available options:
   - **General**: console debug logging and shared network `User-Agent`;
   - **Image Compressor**: global automatic compression toggle, document allowlist, smart compression toggle (adaptive search based on MS-SSIM and local detail patches; shows a performance notice when enabled on mobile and disables automatically on hosts without WebP encoding support), target similarity, default compression quality (used when smart compression is off), and manual maximum edge limit;
   - **Titled Link**: fetch link titles on paste, sync hover title attribute (`data-title`), fallback to hostname on fetch failure, and configurable maximum title length (`0`–`500` graphemes, default `80`, `0` for no truncation);
   - **Document Diff**: enable synchronized scrolling by default for new comparison sessions (desktop layouts only);
   - **Child Document Sorter**: placement of unreferenced child documents (bottom or top), same-notebook-only move restriction, automatic switching to custom sort mode (`sortMode = 6`), and management of active auto-sort bindings;
   - **Quick Tools**: individual enable/disable toggles for lightweight utilities (including `Batch Lock/Unlock Document Editing`);
   - **Link Health**: default scan scope when opening the Dock or triggering from the top-bar menu (All open notebooks / Current document / Specific notebook).

---

# Safety Mechanisms

- **Original Assets Preserved**: Converted WebP files are stored as new assets in `assets/`; the plugin does not physically delete original user files;
- **No Workspace Temp Files**: No temporary log files, queue caches, or `.tmp` dump files are written to the workspace;
- **Pre-write Snapshot Verification**: Target blocks and nodes are verified before updating document references; conflicting concurrent edits abort safely without overwriting content.

---

# Installation

- **Marketplace (Recommended)**: In SiYuan Note, open **Settings -> Marketplace -> Plugins**, search for `OmniKit`, download and enable.
- **Manual Installation**: Download `package.zip` from the [Releases page](https://github.com/Forgo7ten/siyuan-plugin-omnikit/releases), extract into `data/plugins/siyuan-plugin-omnikit/` in your workspace, and restart SiYuan.

---

# Development

### Requirements
- Node.js >= 24.0.0
- pnpm >= 11.4.0
- SiYuan Note >= 3.8.4

### Commands
```bash
# Install dependencies
pnpm install

# Type-check and unit tests
pnpm check
pnpm test

# Build production bundle
pnpm build
```
