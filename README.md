# ComfyUI Grok Prompter

A custom ComfyUI node that generates prompts for image models using the xAI Grok API.

[Русская версия / Russian version → README.ru.md](README.ru.md)

It works in two modes:
- **text → prompt** — you describe an idea in plain words, Grok writes a finished image prompt.
- **image → prompt** — you give it a reference photo, Grok analyzes it (composition, pose, lighting, colors) and writes a prompt that recreates it.

The node has its own interface: a Generate button, an editable prompt field, a review pause, and a prompt lock. Graph execution stops at the node until you approve the prompt, so nothing is sampled with a prompt you have not seen.

## Features

- Interactive review: execution pauses, the prompt appears in an editable field, you edit / regenerate / proceed.
- Prompt lock: after you press Proceed the prompt is locked. Further queue runs reuse the locked text with no API calls. Useful for running many sampler seeds with one prompt.
- Trigger words field: its content is prepended to the start of every prompt exactly as written (added by the node itself, not by Grok).
- Character field: description lines (for example LoRA character lines) that Grok must include in every prompt verbatim.
- Image notes field (image mode): optional refinements applied on top of the image analysis, for example "make it night".
- Model list is loaded from your xAI account automatically after you enter the API key.
- Prompt presets are plain .md files in the `presets` folder. One file = one item in the preset dropdown. The file is sent to Grok as the system prompt.
- Included preset: **Krea RAW** — prompts for raw amateur-looking photos (casual framing, imperfect light, muted colors) for the Krea 2 model.
- Outputs: `prompt` (STRING), `image` (pass-through of the source image), `width`, `height` (INT).

## Installation

1. Copy the `ComfyUI_GrokPrompter` folder into `ComfyUI/custom_nodes/`.

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/tispacegray/ComfyUI_GrokPrompter.git
```

2. Restart ComfyUI. Dependencies (requests, numpy, pillow) are already present in any ComfyUI installation.
3. Add the node: double-click the canvas and search for **Grok Prompter**.

## Usage

### Setup
1. Paste your xAI API key into the key field at the top. The model list will refresh from your account within a couple of seconds. You can also set the `XAI_API_KEY` environment variable instead.
2. Pick a model. For image analysis, reasoning models give noticeably better results.
3. Pick a preset. `Custom` shows a text field where you can write your own system prompt.

### Text → prompt
1. Select the **text → prompt** mode.
2. Fill in **Task** — what you want to generate.
3. Optionally fill in **Trigger words** and **Character**.
4. Press **Generate**. The node runs the graph; execution pauses at the node and the prompt appears in the field on the right.
5. Edit the text if needed. Press **Regenerate** for a new variant. Press **Proceed** to continue the graph with the current text.

### Image → prompt
1. Select the **image → prompt** mode.
2. Provide an image: either connect an IMAGE output to the node's `image` input (it has priority) or pick / upload a file in **Reference image**. A preview appears below.
3. Optionally fill in **Image notes** — changes to apply on top of the photo, for example "make it night".
4. Generate, review, Proceed — same as above.

Note: the Task field is used only in text mode, and Image notes only in image mode. They never mix.

### Prompt lock
- Pressing **Proceed** locks the prompt (the padlock closes, the field border turns green).
- While locked, every queue run outputs the field text instantly: no Grok call, no pause. Change sampler seeds and run the queue as many times as you want.
- **Generate** unlocks automatically and starts a new cycle. The padlock can also be toggled by hand.
- **Regenerate** also works after the graph has finished: the node keeps the last image in memory and can request a new prompt without running the graph.

### Presets
- Add a preset: put a `.md` file into the `presets` folder and restart ComfyUI. The file name becomes the dropdown item name.
- The whole file is sent to Grok as the system prompt. The Character and Trigger words fields are appended to it automatically.

## Outputs

| Output | Type | Description |
|---|---|---|
| prompt | STRING | The final prompt. Connect to CLIP Text Encode. |
| image | IMAGE | Pass-through of the source image. Use for aspect-ratio detection or VAE Encode (img2img). |
| width | INT | Source image width. |
| height | INT | Source image height. |

## Troubleshooting

- **Node loads without the custom interface (plain widgets)** — the `js` folder is missing or the browser cached an old script. Check that `custom_nodes/ComfyUI_GrokPrompter/js/grok_prompter.js` exists, restart ComfyUI and hard-refresh the browser (Ctrl+Shift+F5).
- **"Empty response: max_tokens exhausted"** — the reasoning model spent the token budget on thinking. Switch the model or regenerate.
- **Values land in wrong fields after loading an old workflow** — the node was updated and the widget order changed. Delete the node from the canvas, add a fresh one, re-save the workflow.
- **Import error on startup** — check the folder structure: `__init__.py` must be directly inside `ComfyUI_GrokPrompter`, not one level deeper.

## Requirements

- ComfyUI (a recent version with DOM widget support).
- An xAI account with an API key: https://console.x.ai
