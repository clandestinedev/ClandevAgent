# ClandevAgent 1.0.7 for Android

## Changes

- Code Agent recovers from provider rate limits, invalid plans, and truncated responses. File edits still go through review before they are applied.
- Agent diagnostics show the execution strategy, provider error codes, timing, and retry attempts. Copyable reports omit credentials, private prompts, and file contents.
- Image attachments have clearer names and larger previews. Retrying an upload reuses the original upload when the server already received it.
- Drop Doc preserves document names, shows upload progress, and extracts text for analysis and follow-up questions. The updated backend supports PDF, DOCX, TXT, Markdown, CSV, XLSX, PPTX, JSON, XML, HTML, and common source files.

## Install or update

The APK supports ARM64 and 32-bit ARM Android devices. Open the signed APK and choose **Update** if you already have ClandevAgent installed. This candidate uses package `id.clandev.agent`, version name `1.0.7`, and version code `8`.

Clandev Free’s auxiliary image analysis remains disabled for this rollout. Custom models with configured vision support continue to use their own provider.
