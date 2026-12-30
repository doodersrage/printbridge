# Changelog

All notable changes to PrintBridge are listed here. Versions follow
[Semantic Versioning](https://semver.org/); while the version is 0.x, minor
releases may include breaking changes.

## [0.4.1] - 2026-12-30

### Fixed
- After an update, a browser could run old scripts with the new page, which left the job list empty until a hard refresh. The jobs themselves were not affected.
- If the job list can't be shown, the page now says so instead of leaving it blank.

## [0.4.0] - 2026-12-30

### Added
- **Pause at a height**: pick a layer in the toolpath view and the print waits there, to insert parts or change filament. Not yet tested on a real printer; try it on a small print first.
- **Print queue**: line jobs up and start the next one with **Bed is clear — print next**. Nothing starts by itself.
- **Better time estimates**: learned from how long your earlier prints took, with an expected finish time for the current print.
- **Upload retries** when the printer can't be reached.
- **Update notice** in the header when a newer release is out. It checks GitHub once a day and can be turned off in Settings.
- **Search and filters** for the job list, and older versions of the same model grouped under the newest.
- The `latest` image is rebuilt every month to pick up Debian security updates.

### Changed
- **Simpler job list**: a one-line summary per job with the rest under **Details**, fewer buttons with the others in a **⋯** menu, and a compact layout on phones.
- Starting a print shows one dialog with the picture, time, filament and any spool warning. The browser's own pop-ups are gone.
- Less-used slicing settings moved under **More options**, which lists any that are set.
- Messages about a failed upload are dated and can be dismissed.

### Fixed
- A dropped connection during an upload to the Wi-Fi Box could leave a job stuck on "sending".
- A print that ends while the printer is unreachable or PrintBridge is restarting is now recorded: the job is closed, and history, spool and notifications are updated. Previously the job stayed on "printing" and could only be deleted.
- Uploading a job is refused while the printer is printing a file of the same name, which the upload would have overwritten.
- A damaged job record no longer stops PrintBridge from starting, and job records are written in one step so an interrupted save can't damage them.

### Security
- Updated all Python dependencies, including `certifi` and `opentelemetry-api` versions with known vulnerabilities.

## [0.3.0] - 2026-10-14

### Added
- **Watch folder**: model files and zips saved into a mounted folder are imported and sliced automatically, using an optional preset. Partial downloads are ignored.
- **Find models**: one-click searches on Printables, MakerWorld, Thingiverse, MyMiniFactory and Cults3D.
- Dependabot keeps Python packages, GitHub Actions and the Docker base image up to date.
- Daily automatic backups in the data volume, keeping the last 7 by default and downloadable from Settings → Backup.

### Fixed
- The file picker now accepts `.zip` files (previously only drag-and-drop did).

### Changed
- Browser tests (`tests/e2e`) run in CI against the Docker image before publishing.
- Internal restructure: the API is split into route modules and the frontend into smaller scripts. Behaviour is unchanged.

### Security
- Cross-site write requests (including form posts) are refused, so a web page cannot drive the printer or restore a backup through your browser. This matters most when login is off.
- Settings no longer send saved passwords, tokens or API keys back to the browser.
- The slicer path can only be set by `PRINTBRIDGE_SLICER` (or auto-detection), not through settings or a restored backup.
- "Import from link" refuses loopback, link-local (cloud metadata) and similar addresses, checked on every redirect.
- Zip imports are limited to 512 MB unpacked in total.
- OctoPrint and Moonraker file deletion escapes file names and rejects `..` paths.
- Added `X-Frame-Options`, `X-Content-Type-Options` and `Referrer-Policy` headers.

## [0.2.0] - 2026-10-14

### Added
- **Email notifications** over SMTP (STARTTLS, SSL or plain), with a picture of the model on finished and stopped prints.
- **Home Assistant integration** over MQTT with discovery: status, temperature, progress and time-left sensors; pause, resume, cancel, cool-down and light buttons.
- **Calibration prints**: temperature tower, retraction test, 20 mm size check and first-layer test, with "Save to profile" for the chosen band.
- **Live Z** babystepping (`M290`) during a print.
- **Print history** with monthly and all-time totals, success rate and reprint.
- **Filament prices** and a cost for each job and print.
- **Thumbnails** for jobs, also used in emails.
- **Import from a link**, and **zip uploads** that add every model inside.
- **Combine** several jobs onto one bed.
- **Webcam** relay (any MJPEG or snapshot URL).
- **Backup and restore** of settings, presets, profiles and history.
- Web app manifest and icons for adding PrintBridge to a phone's home screen.
- **Detection of 3MFs made for another printer**: shows the target printer and bed, any scale factor and the units stored in the file, with **Use original size** to undo a stored scale.
- **Spool tracking**: remaining filament on the loaded spool, deducted after each print, with a warning before printing if it won't be enough or the material differs.
- **Resize by dimensions** in the 3D view, and the printed size (W × D × H) on every job.

### Fixed
- The Wi-Fi Box's `err` field is no longer reported as a printer error. It reads 1 during every normal print, which showed "Printer reported error 1" and could trigger false error notifications.
- The Light button shows the box's real light state.

### Verified on hardware
Tested on a Creality Wi-Fi Box 2.0 (firmware V3.04b06) with an Ender-3 V3 SE: status, preheat and cool down, home, light on/off, FTP upload and delete, and finish detection (state 1 → 2 with progress at 100%). Live Z during a print has not been tested on hardware yet.

## [0.1.0] - 2026-10-14

The first versioned release.

### Slicing
- Slices 3MF, STL and OBJ files with PrusaSlicer, using a built-in Creality Ender-3 V3 SE profile.
- Includes Draft, Standard and Fine quality profiles and PLA, PETG and TPU material profiles.
- Per-job options: infill, supports, brim, temperature overrides, scale, rotation, copies, auto-arrange and an optional bed probe.
- Settings saved inside 3MF files from other slicers are ignored, so the G-code always matches this printer. Multi-plate 3MFs from Bambu Studio and OrcaSlicer get a plate picker.
- Emits `M73` progress lines so the Wi-Fi Box and the printer screen can show progress.
- Profiles can be edited in the browser, and custom profiles can be added. Edits are kept in the data volume.
- Named presets for slicing options.

### Printing
- Works with three print hosts: the Creality Wi-Fi Box 2.0 (port-81 API plus FTP upload), OctoPrint and Moonraker.
- Upload only, or upload and start, with a busy guard that refuses to start a print while the printer is printing or offline.
- Pause, resume and cancel; preheat, cool down, home, light and a G-code console.
- A background monitor tracks each job (printing, printed, stopped) and sends ntfy and webhook notifications.
- A printer storage view lists files on the print host and deletes the ones you choose. Old jobs can be deleted automatically.

### Interface
- A single-page web UI with light and dark themes that works on phones.
- 3D view with two tabs: the model as placed on the bed, and the sliced toolpaths with a layer slider.
- An upload progress bar.
- Optional single-user login, configured through environment variables.

### Deployment
- Docker image for `linux/amd64` and `linux/arm64`, published to `ghcr.io/doodersrage/printbridge`.
- Before the image is published, CI runs the tests and slices a test model inside the container.

[0.4.1]: https://github.com/doodersrage/printbridge/releases/tag/v0.4.1
[0.4.0]: https://github.com/doodersrage/printbridge/releases/tag/v0.4.0
[0.3.0]: https://github.com/doodersrage/printbridge/releases/tag/v0.3.0
[0.2.0]: https://github.com/doodersrage/printbridge/releases/tag/v0.2.0
[0.1.0]: https://github.com/doodersrage/printbridge/releases/tag/v0.1.0
