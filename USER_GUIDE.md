# AI Watermark Removal Agent

This is a local-first restoration agent for images you own or are authorized to edit. It never uploads images to an external service.

## Start the interface

Open PowerShell in this folder and run:

```powershell
.\start.ps1
```

Choose a password of at least 16 characters when prompted. Open [the local dashboard](http://127.0.0.1:4178/) and sign in as `admin` with that password. Keep the PowerShell window running. Choose images, a complete folder, or a ZIP, then select **Start Processing**. Download `Processed.zip` and the JSON processing report when the batch finishes.

## Vercel

Import the repository as a Vercel project and set a sensitive, server-side environment variable named `DASHBOARD_PASSWORD` before deploying. Use a unique password of at least 16 characters. The sign-in username is `admin`. Without a configured password, the deployment returns an access-configuration error.

The live version sends up to three images per request within a 4 MiB total, so those images reuse the same LaMa session. Each image must be up to 4 MiB and 25 megapixels. Progress updates show the current photo, model loading when needed, restoration and quality checks. If a request ends early, finished results are retained and unfinished photos are flagged for review. In the live dashboard, pause takes effect after the current group.

The browser holds the batch and builds the ZIP, so download your results and report before closing or refreshing the tab. The function removes its image scratch files after processing. Use the local dashboard for larger individual files and persistent history.

## Command line

```powershell
node src/cli.js "C:\path\to\Godrej_Project"
node src/cli.js "C:\path\to\images.zip"
node src/cli.js "C:\path\to\Front View.jpg" --output "C:\path\to\Processed"
```

For folders, the default destination is `Processed/<original folder name>` beside the input. For a single image, it is `Processed/<original filename>`. Reports and resume state are kept in `.watermark-agent-reports`, outside the processed image tree.

## Preservation behavior

- Original files are never overwritten.
- Relative folders, filename spelling, case, spaces, and extensions are retained.
- Images with no high-confidence watermark are copied without re-encoding.
- Images that cannot be decoded or safely restored are copied unchanged and marked `manual_review`.
- Resolution is verified after every processed image.
- OCR protects common real-estate labels and measurements; ambiguous overlaps are not modified.
- Interrupted jobs resume by SHA-256 checksum and existing output state.

## Formats

The installed Sharp/libvips build handles JPEG, PNG, WebP, TIFF, AVIF and many HEIF/HEIC inputs. BMP uses a dedicated local codec. If the installed codec cannot decode a particular HEIC/HEIF variant, the original is preserved and reported for manual review.

## Important quality boundary

The dashboard uses local LaMa inpainting when the engine is installed and the image is a supported single-frame JPEG, PNG or WebP. It recognizes the diagonal Housiey.com overlay on renders similar to the tested layout, tolerates small shifts in position and uses OCR for other recognized text. The report lists the method used. A detected residual or processing error sends the image to manual review. Choose **Inspect full size** to switch between before and after at 100% zoom while checking unfamiliar logos, faint marks and fine architectural detail.

Automatic restoration is intentionally conservative. High-confidence watermark text and common URL/stock marks are processed. Unrecognized logos, complex repeated patterns, watermarks over technical labels, and large uncertain regions are preserved and flagged rather than guessed. Hidden measurements or architectural details are never invented.

## Test

```powershell
node --test test/*.test.js
node scripts/make-sample.js
node src/cli.js sample-input --output sample-output
```

The sample creates one watermarked exterior and one clean image, runs the full inventory/detection/restoration/report workflow, and preserves the nested filenames.
