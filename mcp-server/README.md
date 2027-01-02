# ImgCompress MCP server

Lets an AI assistant convert images on your own [ImgCompress](../ReadMe.md). Ask Claude Desktop, Claude Code or any other [MCP](https://modelcontextprotocol.io) client things like "make every photo in ~/Pictures/holiday a WebP under 300 KB", and the results are saved next to the originals.

- **Runs on your computer.** The MCP client starts it and talks to it over stdio, so it opens no port.
- **One more client of the REST API** (`/api/v1`), like the web UI. Your ImgCompress container does the work, with its local AI models. Nothing goes to a cloud service.
- **Not in the Docker image.** The container stays as it is; this is a separate, optional package.

## Requirements

- ImgCompress 1.1.0 or newer, reachable from this computer.
- [uv](https://docs.astral.sh/uv/) (recommended) or Python 3.11+ with pip.

Nothing changes on the container: by default, scripts on your network may call the API. If the container has a `PUBLIC_API_KEY` (always the case with `API_ONLY=true`), give the same key to the MCP server as `IMGCOMPRESS_API_KEY`.

## Set up

Use the release tag that matches your container (`release_1.1.0` for 1.1.0).

**Claude Desktop:** Settings → Developer → Edit Config, then add:

```json
{
  "mcpServers": {
    "imgcompress": {
      "command": "uvx",
      "args": [
        "--from", "git+https://github.com/karimz1/imgcompress@release_1.1.0#subdirectory=mcp-server",
        "imgcompress-mcp"
      ],
      "env": {
        "IMGCOMPRESS_URL": "http://localhost:3001"
      }
    }
  }
}
```

Restart Claude Desktop. With a key, add `"IMGCOMPRESS_API_KEY": "<the container's PUBLIC_API_KEY>"` to `env`.

**Claude Code:**

```bash
claude mcp add --transport stdio --env IMGCOMPRESS_URL=http://localhost:3001 imgcompress \
  -- uvx --from "git+https://github.com/karimz1/imgcompress@release_1.1.0#subdirectory=mcp-server" imgcompress-mcp
```

**Other clients** (Cursor, VS Code, Windsurf, ...): the same command, arguments and environment in their MCP settings.

**Without uv:** `pip install "git+https://github.com/karimz1/imgcompress@release_1.1.0#subdirectory=mcp-server"`, then use `imgcompress-mcp` as the command. From a clone of this repository: `pip install ./mcp-server`.

## Settings

| Variable | Default | What it is |
|---|---|---|
| `IMGCOMPRESS_URL` | `http://localhost:3001` | The address you open ImgCompress at. With or without `/api/v1` at the end; a sub path behind a reverse proxy works too. |
| `IMGCOMPRESS_API_KEY` | not set | The container's `PUBLIC_API_KEY`, when it has one. Sent as `Authorization: Bearer <key>`. |

## Tools

| Tool | What it does | API |
|---|---|---|
| `convert_images` | Converts, compresses, resizes, removes the background, upscales with AI, fits to an exact size or makes a PDF, and saves the results on this computer. Takes every option of the conversion form, and they combine. | `POST /jobs`, `GET /jobs/{id}`, `GET /jobs/{id}/files/{name}` |
| `list_formats` | The 70+ input types and the output formats. | `GET /formats` |
| `server_info` | Version, limits (largest upload, largest AI upscaling output, how long results are kept) and which AI upscaling models are installed. | `GET /info`, `GET /models/upscale` |

How `convert_images` works:

- **Inputs:** full paths of images or folders. A folder adds the images directly in it (not sub folders, not hidden files). Only types the container reads are uploaded; they are checked with `GET /formats` first, so a wrong path never sends, say, a text file or an SSH key.
- **Results:** saved in `output_dir`, by default next to the first input. An existing file is never overwritten: `photo.webp` becomes `photo_1.webp`.
- **Long work:** it runs as a background job, like in the web UI, and the client sees the progress (files, and the tiles of an AI upscale). If the client cancels the request, the job is canceled on the server too.
- **Answer:** the paths and sizes of the saved files, the inputs that failed (the others are still saved), the total size before and after, and how long the server took.

Things to ask:

- "Convert every photo in ~/Pictures/holiday to WebP, 1600 px wide, into ~/Pictures/holiday/web."
- "Remove the background from ~/Desktop/product.jpg and keep it as a PNG."
- "Make a 1280 x 720 YouTube thumbnail from ~/Desktop/cover.png on a blurred background."
- "Shrink ~/Desktop/logo.png below 50 KB."
- "Upscale ~/Desktop/old-photo.jpg to 4K." (AI upscaling can take minutes per image on a CPU.)
- "Put these three scans into A4 PDFs."

## Security

- It runs with your user's rights and reads the files the assistant names. Only image types the container reads leave this computer.
- It only adds new files to the output folder and never overwrites or deletes one.
- The API key goes only to `IMGCOMPRESS_URL`, in the `Authorization` header, and is never logged. Use `https://` for a server outside your network.
- The job token stays in memory and travels only in the `X-Job-Token` header, like in the web UI.

## Development

```bash
cd mcp-server
python -m venv .venv
.venv/bin/pip install -e ".[test]"
.venv/bin/pytest
```

The unit tests use a fake API and need no container. With `IMGCOMPRESS_E2E_URL` set (and `IMGCOMPRESS_E2E_API_KEY` for a container with a key), `tests/test_container.py` also runs the tools against a running container, once over stdio like a real client. Its contract test compares the options of `convert_images` with the `POST /jobs` form in the container's OpenAPI document, so it needs `ENABLE_PUBLIC_API=true`. The CI job `test-mcp-server` runs all of it against the image built from the same commit.

A new option in `backend/image_converter/application/conversion_options.py` therefore needs a matching parameter of `convert_images` in `imgcompress_mcp/server.py`.

To try the tools by hand, use the [MCP Inspector](https://github.com/modelcontextprotocol/inspector): `npx @modelcontextprotocol/inspector .venv/bin/imgcompress-mcp`.
