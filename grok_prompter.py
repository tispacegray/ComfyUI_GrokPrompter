# ---
# Grok Prompter v3 — pause-review prompter via xAI API
# Runs inside graph execution (full queue or "execute to selected output").
# Calls Grok, pauses, shows the prompt in the node's editable field,
# waits for Regenerate / Approve. No modals, everything in the node.
# Outputs: prompt (STRING), image passthrough (IMAGE), width, height.
# ---

import base64
import io
import json
import os
import queue
import time

import numpy as np
import requests
from PIL import Image

NODE_DIR = os.path.dirname(os.path.realpath(__file__))
PRESETS_DIR = os.path.join(NODE_DIR, "presets")

XAI_BASE_URL = os.environ.get("XAI_API_BASE", "https://api.x.ai").rstrip("/")

FALLBACK_MODELS = [
    "grok-4-0709",
    "grok-4-fast-reasoning",
    "grok-4-fast-non-reasoning",
]

REVIEW_TIMEOUT_SEC = 30 * 60  # stop waiting after 30 min

# node_id -> Queue with user decisions from the frontend
_pending: "dict[str, queue.Queue]" = {}

# node_id -> last image b64 seen during execution (for regenerate outside review)
_last_image: "dict[str, str]" = {}


# ----------------------------------------------------------------------
# Presets
# ----------------------------------------------------------------------

def _discover_presets():
    names = []
    try:
        for fname in sorted(os.listdir(PRESETS_DIR)):
            if fname.lower().endswith(".md"):
                names.append(os.path.splitext(fname)[0])
    except OSError:
        pass
    names.append("Custom")
    return names


def _load_preset_text(preset_name):
    path = os.path.join(PRESETS_DIR, f"{preset_name}.md")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return ""


# ----------------------------------------------------------------------
# Image helpers
# ----------------------------------------------------------------------

def _tensor_to_b64(tensor):
    if hasattr(tensor, "detach"):
        array = tensor.detach().cpu().numpy()
    else:
        array = np.asarray(tensor)
    if array.ndim == 4:
        array = array[0]
    if array.ndim == 3 and array.shape[0] in (1, 2, 3, 4):
        array = np.transpose(array, (1, 2, 0))
    array = np.clip(array * 255.0, 0, 255).astype(np.uint8)
    img = Image.fromarray(array)
    img.thumbnail((1568, 1568), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("utf-8")


def _file_to_tensor(image_name):
    import torch
    import folder_paths
    path = folder_paths.get_annotated_filepath(image_name)
    img = Image.open(path).convert("RGB")
    array = np.asarray(img).astype(np.float32) / 255.0
    return torch.from_numpy(array)[None, ...]  # [1,H,W,3]


def _blank_tensor():
    import torch
    return torch.zeros((1, 1, 1, 3), dtype=torch.float32)


# ----------------------------------------------------------------------
# Grok call
# ----------------------------------------------------------------------

def call_grok(api_key, task, model, preset, custom_system_prompt,
              character, trigger_words="", image_b64=None):
    key = (api_key or "").strip() or os.environ.get("XAI_API_KEY", "").strip()
    if not key:
        raise ValueError("xAI API key is missing: fill the api_key field or set XAI_API_KEY.")

    system_prompt = (custom_system_prompt or "").strip() if preset == "Custom" \
        else _load_preset_text(preset)

    trigger_words = (trigger_words or "").strip()
    if trigger_words:
        system_prompt += (
            "\n\n# TRIGGER TOKENS NOTE\n"
            "Special trigger tokens will be automatically prepended to the very start of your "
            "prompt by an external system. Do NOT write them yourself and do NOT duplicate them."
        )

    character = (character or "").strip()
    if character:
        system_prompt += (
            "\n\n# MANDATORY CHARACTER BLOCK\n"
            "The user has a fixed character description (e.g. LoRA trigger lines). "
            "You MUST include the following lines VERBATIM, word for word, inside every prompt you output. "
            "Do not rephrase, translate, shorten or omit them:\n"
            f"{character}"
        )

    messages = []
    if system_prompt.strip():
        messages.append({"role": "system", "content": system_prompt.strip()})

    user_content = []
    task_text = (task or "").strip()
    if image_b64:
        user_content.append({
            "type": "image_url",
            "image_url": {"url": f"data:image/png;base64,{image_b64}", "detail": "high"},
        })
        if task_text:
            framed = (
                "Analyze the attached image and write the image-generation prompt "
                "following your system rules. The image is the PRIMARY source: take the "
                "scene, composition, pose and lighting from it. The following user notes "
                "are secondary refinements applied ON TOP of the image analysis - they "
                "refine it, they do NOT replace it:\n" + task_text
            )
        else:
            framed = "Analyze this image and write the image-generation prompt as instructed."
        user_content.append({"type": "text", "text": framed})
        temperature = 0.4   # precise scene analysis
    else:
        if not task_text:
            raise ValueError("Provide a task or connect/select an image.")
        user_content.append({"type": "text", "text": task_text})
        temperature = 0.9   # creative text-to-prompt

    messages.append({"role": "user", "content": user_content})

    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": 8192,
    }

    response = requests.post(
        f"{XAI_BASE_URL}/v1/chat/completions",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        json=payload,
        timeout=300,
    )
    if response.status_code >= 400:
        raise RuntimeError(f"xAI API error {response.status_code}: {response.text[:500]}")

    body = response.json()
    choices = body.get("choices") or []
    if not choices:
        raise RuntimeError("xAI API returned no choices.")
    first = choices[0]
    message = first.get("message") or {}
    content = message.get("content")
    def _finish(text):
        return f"{trigger_words}, {text}" if trigger_words else text

    if isinstance(content, list):
        text = "".join(
            part.get("text", "") if isinstance(part, dict) else str(part)
            for part in content
        ).strip()
        if text:
            return _finish(text)
    if isinstance(content, str) and content.strip():
        return _finish(content.strip())

    finish = first.get("finish_reason", "?")
    usage = body.get("usage") or {}
    reasoning_used = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
    if finish == "length":
        hint = "max_tokens exhausted"
        if reasoning_used:
            hint += f" ({reasoning_used} tokens burned on reasoning)"
        raise RuntimeError(f"Empty response: {hint}.")
    print(f"[GrokPrompter] Empty content. finish_reason={finish}, body: {json.dumps(body)[:800]}")
    raise RuntimeError(f"Unable to extract text from xAI response (finish_reason={finish}).")


# ----------------------------------------------------------------------
# Node
# ----------------------------------------------------------------------

class GrokPrompter:
    """
    Pause-review Grok prompter.
    Queue the graph (or 'execute to selected output') -> node calls Grok,
    pauses, shows the prompt in its editable field. Edit / ↻ Regenerate /
    ✓ Approve. Downstream continues only after approve.
    auto_approve=True skips the pause; prompt_lock=True reuses the field text with no Grok call.
    """

    @classmethod
    def INPUT_TYPES(cls):
        try:
            import folder_paths
            files = ["none"] + sorted(
                f for f in os.listdir(folder_paths.get_input_directory())
                if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".bmp"))
            )
        except Exception:
            files = ["none"]
        return {
            "required": {
                "api_key": ("STRING", {"multiline": False, "default": "",
                                       "tooltip": "xAI API key. Empty = XAI_API_KEY env var."}),
                "mode": (["text \u2192 prompt", "image \u2192 prompt"], {"default": "text \u2192 prompt",
                         "tooltip": "text: prompt from task only. image: Grok analyzes the image (input or image_file)."}),
                "model": (FALLBACK_MODELS, {"default": "grok-4-0709",
                                            "tooltip": "List refreshes from your xAI account when api_key is set."}),
                "preset": (_discover_presets(), {}),
                "custom_system_prompt": ("STRING", {"multiline": True, "default": "",
                                                    "tooltip": "Used only when preset = Custom."}),
                "trigger_words": ("STRING", {"multiline": False, "default": "",
                                             "tooltip": "LoRA trigger tokens. Prepended verbatim to the START of every prompt (added by the node, not by Grok)."}),
                "character": ("STRING", {"multiline": True, "default": "",
                                         "tooltip": "Character lines (LoRA triggers etc). Included verbatim in every prompt."}),
                "task": ("STRING", {"multiline": True, "default": "",
                                    "tooltip": "What to generate. With an image: extra instructions (can be empty)."}),
                "image_notes": ("STRING", {"multiline": True, "default": "",
                                           "tooltip": "image mode only: refinements applied on top of the image analysis."}),
                "image_file": (files, {"tooltip": "Reference image if nothing is connected to the image input."}),
                "auto_approve": ("BOOLEAN", {"default": False,
                                             "tooltip": "Skip review pause — send generated prompt straight through (batch mode)."}),
                "prompt_lock": ("BOOLEAN", {"default": False,
                                            "tooltip": "ON = output the field text as-is, no Grok call, no pause. Set automatically on Approve."}),
                "generated_prompt": ("STRING", {"multiline": True, "default": "",
                                                "tooltip": "Prompt appears here during review. Editable."}),
            },
            "optional": {
                "image": ("IMAGE", {"tooltip": "Optional image input. Takes priority over image_file."}),
            },
            "hidden": {
                "uid": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("STRING", "IMAGE", "INT", "INT")
    RETURN_NAMES = ("prompt", "image", "width", "height")
    FUNCTION = "run"
    CATEGORY = "GrokPrompter"
    OUTPUT_NODE = True  # allows "execute to selected output nodes" straight on this node

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        return True  # model list is dynamic, image_file allows "none"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")  # interactive node: always execute

    def run(self, api_key, mode, model, preset, custom_system_prompt, character,
            trigger_words, task, image_notes, image_file, auto_approve, prompt_lock,
            generated_prompt, image=None, uid=None):
        from server import PromptServer
        uid = str(uid)
        i2i = mode.startswith("image")

        # --- resolve image ------------------------------------------------
        img_tensor = None
        if image is not None:
            img_tensor = image
        elif image_file and image_file != "none":
            img_tensor = _file_to_tensor(image_file)

        img_b64 = None
        if i2i:
            if img_tensor is None:
                raise ValueError("[GrokPrompter] image \u2192 prompt mode: connect an image or pick image_file.")
            img_b64 = _tensor_to_b64(img_tensor)
            _last_image[uid] = img_b64  # for regenerate outside review

        # --- lock fast-path: locked prompt goes straight through -----------
        if prompt_lock:
            text = (generated_prompt or "").strip()
            if not text:
                raise ValueError("[GrokPrompter] prompt_lock is ON but the prompt field is empty.")
            if img_tensor is None:
                img_tensor = _blank_tensor()
            return {
                "ui": {"generated_prompt": [text]},
                "result": (text, img_tensor, int(img_tensor.shape[2]), int(img_tensor.shape[1])),
            }

        # Task belongs to text mode, image_notes to image mode — never cross-leak
        task = (image_notes or "") if i2i else (task or "")
        values = {
            "api_key": api_key, "task": task, "model": model, "preset": preset,
            "custom_system_prompt": custom_system_prompt, "character": character,
            "trigger_words": trigger_words,
        }

        prompt_text = call_grok(image_b64=img_b64, **values)

        # --- review loop ----------------------------------------------------
        if not auto_approve:
            _pending[uid] = queue.Queue()
            try:
                PromptServer.instance.send_sync(
                    "grok_prompter_review", {"node_id": uid, "prompt": prompt_text})
                deadline = time.time() + REVIEW_TIMEOUT_SEC
                while True:
                    try:
                        msg = _pending[uid].get(timeout=0.25)
                    except queue.Empty:
                        self._check_interrupt()
                        if time.time() > deadline:
                            print("[GrokPrompter] Review timeout — auto-approving current prompt.")
                            break
                        continue

                    action = msg.get("action")
                    if action == "approve":
                        edited = (msg.get("text") or "").strip()
                        if edited:
                            prompt_text = edited
                        break
                    if action == "regenerate":
                        # allow tweaked task/character/preset from the node
                        for k in values:
                            if k in msg.get("values", {}):
                                values[k] = msg["values"][k]
                        try:
                            prompt_text = call_grok(image_b64=img_b64, **values)
                            PromptServer.instance.send_sync(
                                "grok_prompter_review",
                                {"node_id": uid, "prompt": prompt_text})
                        except Exception as err:
                            PromptServer.instance.send_sync(
                                "grok_prompter_review",
                                {"node_id": uid, "error": str(err)})
            finally:
                _pending.pop(uid, None)
                PromptServer.instance.send_sync(
                    "grok_prompter_done", {"node_id": uid})

        # --- outputs --------------------------------------------------------
        if img_tensor is None:
            img_tensor = _blank_tensor()
        height = int(img_tensor.shape[1])
        width = int(img_tensor.shape[2])

        return {
            "ui": {"generated_prompt": [prompt_text]},
            "result": (prompt_text, img_tensor, width, height),
        }

    @staticmethod
    def _check_interrupt():
        try:
            from comfy.model_management import throw_exception_if_processing_interrupted
            throw_exception_if_processing_interrupted()
        except ImportError:
            pass


# ----------------------------------------------------------------------
# HTTP routes (only inside ComfyUI)
# ----------------------------------------------------------------------

try:
    from server import PromptServer
    from aiohttp import web

    @PromptServer.instance.routes.post("/grok_prompter/review")
    async def grok_prompter_review(request):
        data = await request.json()
        uid = str(data.get("node_id", ""))
        q = _pending.get(uid)
        if q is None:
            return web.json_response({"error": "No pending review for this node."}, status=404)
        q.put(data)
        return web.json_response({"ok": True})

    @PromptServer.instance.routes.post("/grok_prompter/generate")
    async def grok_prompter_generate(request):
        try:
            data = await request.json()
            uid = str(data.get("node_id", ""))
            values = data.get("values", {})
            i2i = str(data.get("mode", "")).startswith("image")
            img_b64 = None
            if i2i:
                img_b64 = _last_image.get(uid)
                if img_b64 is None:
                    image_file = data.get("image_file", "none")
                    if image_file and image_file != "none":
                        import asyncio as _a
                        loop = _a.get_event_loop()
                        tensor = await loop.run_in_executor(None, _file_to_tensor, image_file)
                        img_b64 = _tensor_to_b64(tensor)
                        _last_image[uid] = img_b64
                if img_b64 is None:
                    return web.json_response(
                        {"error": "No image cached for this node \u2014 run the graph once (or pick image_file)."},
                        status=400)
            import asyncio
            loop = asyncio.get_event_loop()
            prompt = await loop.run_in_executor(None, lambda: call_grok(
                api_key=values.get("api_key", ""),
                task=values.get("task", ""),
                model=values.get("model", FALLBACK_MODELS[0]),
                preset=values.get("preset", "Custom"),
                custom_system_prompt=values.get("custom_system_prompt", ""),
                character=values.get("character", ""),
                trigger_words=values.get("trigger_words", ""),
                image_b64=img_b64,
            ))
            return web.json_response({"prompt": prompt})
        except Exception as err:
            return web.json_response({"error": str(err)}, status=400)

    @PromptServer.instance.routes.post("/grok_prompter/models")
    async def grok_prompter_models(request):
        try:
            data = await request.json()
            key = (data.get("api_key") or "").strip() or os.environ.get("XAI_API_KEY", "").strip()
            if not key:
                return web.json_response({"models": FALLBACK_MODELS})
            import asyncio
            loop = asyncio.get_event_loop()
            def fetch():
                r = requests.get(f"{XAI_BASE_URL}/v1/models",
                                 headers={"Authorization": f"Bearer {key}"}, timeout=30)
                r.raise_for_status()
                ids = [m.get("id") for m in r.json().get("data", []) if m.get("id")]
                bad = ("imagine", "build", "code", "image", "video", "tts", "whisper")
                ids = [m for m in ids if "grok" in m and not any(b in m for b in bad)]
                return ids or FALLBACK_MODELS
            models = await loop.run_in_executor(None, fetch)
            return web.json_response({"models": models})
        except Exception as err:
            return web.json_response({"models": FALLBACK_MODELS, "error": str(err)})

except ImportError:
    pass


NODE_CLASS_MAPPINGS = {
    "GrokPrompter": GrokPrompter,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "GrokPrompter": "🤖 Grok Prompter",
}
