# HezPDF-Snap Workspace Rules

- **AI Studio Ownership**: Google AI Studio owns `src/`, `public/`, and `index.html`. NEVER modify, delete, or refactor files in those folders.
- **Desktop Wrapper Isolation**: Keep ALL Windows desktop wrapper code and native features strictly isolated inside `src-tauri/`.
- **Root Configuration Constraints**: Only touch root files (`package.json`, `vite.config.ts`) if strictly required for Tauri CLI scripts, and summarize any changes made to them.
- Never read or inspect files inside src-tauri/target/, node_modules/, dist/, or any .pdf/.hez files.