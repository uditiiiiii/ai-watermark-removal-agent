---
name: ai-watermark-removal-agent
description: Remove watermarks from user-provided or authorized image files, folders, or ZIP archives with conservative local processing and exact filename, resolution, and folder preservation. Use when the user says REMOVE WATERMARK or requests authorized bulk watermark restoration.
---

# AI Watermark Removal Agent

Use the bundled local application for watermark restoration. Do not send images to external services without fresh user authorization.

## Run

Locate the application folder supplied with this skill. For an image, folder, or ZIP, run:

```powershell
node src/cli.js "<input path>"
```

Use `start.ps1` when the user wants the upload interface, previews, pause/resume, or ZIP download.

## Invariants

- Work only on images the user provides or identifies as authorized.
- Never overwrite inputs. Keep output under a separate `Processed` directory.
- Preserve every filename, extension, folder component, dimensions, aspect ratio, orientation, transparency, and supported metadata.
- Do not crop, resize, regenerate the whole image, recolor, sharpen, or add objects.
- Copy no-watermark images without re-encoding.
- Copy uncertain or unsupported images unchanged and flag them for manual review.
- Protect measurements, floor-plan labels, map names, directions, genuine signage, and project text. Never reconstruct hidden technical data by guessing.
- Keep reports, state, and temporary files outside the processed image tree.

## Completion

Read the JSON report and verify `accountedFor`, filename/folder verification, resolution verification, failures, and manual-review items. Return the `Processed` folder or ZIP plus the report. Never describe a manual-review or failed item as successfully restored.

For application operation and format boundaries, read the bundled `USER_GUIDE.md`.
