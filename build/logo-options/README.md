# Logo options

Nest uses **honeycomb** (three cells: database, HTTP and terminal). Two other designs are kept here:

| Option | Idea |
| --- | --- |
| `honeycomb` (current) | A honeycomb ("nest") of three cells: database (teal), `</>` HTTP (light gray) and `>_` terminal (indigo) |
| `nodes` | An "N" drawn as connected nodes, like servers, APIs and databases linked together |
| `braces` | A database nested between JSON curly braces `{ }`, the payload format of HTTP APIs |

Each folder has the SVG source, a 1024 px PNG (macOS / Linux) and a multi-size ICO (Windows).

To switch, run `npm run logo -- nodes` (or `braces`, `honeycomb`). It copies the files to
`build/icon.svg`, `build/icon.png`, `build/icon.ico` and `src/assets/logo.svg` (window, installers
and the in-app header). Restart `npm run dev`, or rebuild the installers, to see the change.
