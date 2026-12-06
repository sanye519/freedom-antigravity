"""双引擎本地翻译微服务：Hunyuan-MT-7B 或 Argos Translate，可自由切换。

只监听本机，不调用在线翻译。Python 适配服务本身只依赖标准库；
选择 Argos 时需要另行安装 argostranslate 及 en -> zh 语言包。

GET  /health?engine=hunyuan|argos
POST /translate {"text": "...", "engine": "hunyuan|argos"}
"""
import hashlib
import json
import os
import pathlib
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get('AGY_TRANSLATE_PORT', '7792'))
MODEL_HOST = os.environ.get('AGY_HUNYUAN_URL', 'http://127.0.0.1:7795').rstrip('/')
DATA_DIR = pathlib.Path(__file__).resolve().parent / 'data'
CACHE_FILE = DATA_DIR / 'translation-cache.json'
CACHE_LOCK = threading.Lock()
REQUEST_LOCKS = {'hunyuan': threading.Lock(), 'argos': threading.Lock()}
CACHE = {}
PROMPT = 'Translate into natural, fluent Simplified Chinese without explanation. Preserve technical details, Markdown and code; do not summarize or expand.'
PROTECTED = re.compile(r'```[\s\S]*?```|`[^`\n]+`|https?://[^\s<>()]+')


def normalize_engine(value):
    return 'argos' if str(value or '').strip().lower() == 'argos' else 'hunyuan'


def load_cache():
    global CACHE
    try:
        value = json.loads(CACHE_FILE.read_text(encoding='utf-8'))
        if isinstance(value, dict) and isinstance(value.get('items'), dict):
            CACHE = {
                k: v for k, v in value['items'].items()
                if isinstance(v, dict) and isinstance(v.get('translated'), str)
            }
    except Exception:
        CACHE = {}


def cache_key(text, engine):
    prefix = 'argos-en-zh-v1:' if engine == 'argos' else 'hunyuan-mt-7b-v5:'
    return prefix + hashlib.sha256(text.encode('utf-8')).hexdigest()


def cache_get(text, engine):
    key = cache_key(text, engine)
    with CACHE_LOCK:
        item = CACHE.get(key)
        if item:
            CACHE.pop(key)
            CACHE[key] = item
        return item


def cache_put(text, translated, engine):
    key = cache_key(text, engine)
    with CACHE_LOCK:
        CACHE[key] = {'translated': translated, 'createdAt': int(time.time() * 1000)}
        if len(CACHE) > 12000:
            for old_key in list(CACHE)[:len(CACHE) - 10000]:
                CACHE.pop(old_key, None)
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        temp = CACHE_FILE.with_suffix('.tmp')
        temp.write_text(
            json.dumps({'version': 3, 'engines': ['hunyuan', 'argos'], 'items': CACHE}, ensure_ascii=False),
            encoding='utf-8',
        )
        os.replace(temp, CACHE_FILE)


def is_translatable(text):
    clean = PROTECTED.sub('', text)
    return len(re.findall(r'[A-Za-z]{2,}', clean)) >= 2 and len(re.findall(r'[A-Za-z]', clean)) >= 12


def validate_translation(source, translated):
    """Reject obvious refusals, prompt leakage, and English-only failures."""
    if not translated or len(translated) > max(12000, len(source) * 12):
        return False
    if not is_translatable(source):
        return True
    clean_source = PROTECTED.sub('', source)
    clean_translation = PROTECTED.sub('', translated)
    cjk = len(re.findall(r'[一-鿿]', clean_translation))
    english_words = len(re.findall(r'\b[A-Za-z]{3,}\b', clean_translation))
    source_words = len(re.findall(r'\b[A-Za-z]{2,}\b', clean_source))
    if cjk < 2 or (source_words >= 8 and english_words > source_words * 1.35 and cjk < 12):
        return False
    if re.search(r'作为(?:一个|一款)?(?:AI|人工智能)|以下是(?:翻译|原文)|Translation:', translated, re.I):
        return False
    leaked_markers = (
        '请保留所有的 Markdown',
        '仅应包含中文翻译',
        '切勿机械地逐字翻译',
        '不要对原文内容进行总结',
    )
    if any(marker in translated for marker in leaked_markers):
        return False
    return True


def translate_with_hunyuan(text):
    # The GGUF chat template is most reliable with one user message. A separate
    # system prompt can be continued into the translated answer.
    payload = {
        'messages': [
            {'role': 'user', 'content': PROMPT + '\n\n' + text},
        ],
        'temperature': 0.2,
        'top_p': 0.6,
        'top_k': 20,
        'repetition_penalty': 1.05,
        'max_tokens': min(8192, max(512, len(text) * 3)),
        'stream': False,
        'add_generation_prompt': False,
        'cache_prompt': True,
    }
    req = urllib.request.Request(
        MODEL_HOST + '/v1/chat/completions',
        data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
        headers={'Content-Type': 'application/json; charset=utf-8'},
    )
    with urllib.request.urlopen(req, timeout=240) as response:
        data = json.load(response)
    choices = data.get('choices') or []
    if not choices:
        raise RuntimeError('翻译模型没有返回内容')
    translated = str(choices[0].get('message', {}).get('content', '')).strip()
    if not validate_translation(text, translated):
        raise RuntimeError('译文质量校验未通过，保留原文')
    return translated


# ── Argos Translate：保留原来的轻量离线模型和代码保护逻辑 ──
_ARGOS_TRANSLATOR = None
_ARGOS_LOCK = threading.Lock()
_FENCE_RE = re.compile(r'(```[\s\S]*?```)')
_LIST_PREFIX_RE = re.compile(r'^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s+)+)')
_PROTECT_RE = re.compile(
    r'`[^`\n]+`'
    r'|https?://[^\s<>()]+'
    r'|(?:[A-Za-z]:)?(?:[\\/][A-Za-z0-9._-]+)+/?'
    r'|\b[A-Za-z0-9._-]+/[A-Za-z0-9._/-]+\b'
    r'|\b[A-Za-z0-9_-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|css|html|json|md|ps1|sh|yml|yaml|txt|log)\b'
    r'|[\u4e00-\u9fff]+(?:[\u3000-\u303f\uff00-\uffef\s]*[\u4e00-\u9fff]+)*'
)


def _split_offline_sentences(text, max_chars=420):
    """纯离线分句，避免 stanza 联网及 CTranslate2 超长截断。"""
    out = []
    for raw in re.split(r'(?<=[.!?。！？])\s+|\n+', text or ''):
        seg = raw.strip()
        if not seg:
            continue
        while len(seg) > max_chars:
            cut = seg.rfind(' ', 80, max_chars)
            if cut <= 0:
                cut = max_chars
            out.append(seg[:cut].strip())
            seg = seg[cut:].strip()
        if seg:
            out.append(seg)
    return out or ([text] if text else [])


class _RegexSentencizer:
    def split_sentences(self, text):
        return _split_offline_sentences(text)


def _load_argos():
    global _ARGOS_TRANSLATOR
    if _ARGOS_TRANSLATOR is not None:
        return _ARGOS_TRANSLATOR
    with _ARGOS_LOCK:
        if _ARGOS_TRANSLATOR is not None:
            return _ARGOS_TRANSLATOR
        import argostranslate.translate as tr

        langs = tr.get_installed_languages()
        en = next((lang for lang in langs if lang.code == 'en'), None)
        zh = next((lang for lang in langs if lang.code == 'zh'), None)
        if not en or not zh:
            raise RuntimeError('缺少 en 或 zh 语言包，请先安装 Argos Translate 的 en -> zh')
        translator = en.get_translation(zh)
        if translator is None:
            raise RuntimeError('Argos Translate 的 en -> zh 翻译包未安装')
        for obj in (translator, getattr(translator, 'underlying', None)):
            if obj is not None and hasattr(obj, 'sentencizer'):
                obj.sentencizer = _RegexSentencizer()
        _ARGOS_TRANSLATOR = translator
        return translator


def _pick_ph_prefix(text):
    for candidate in ('PH', 'VP', 'ZQ', 'KX'):
        if candidate not in text:
            return candidate
    return 'XPH'


def _protect_spans(text):
    prefix = _pick_ph_prefix(text)
    saved = []

    def _repl(match):
        idx = len(saved)
        saved.append(match.group(0))
        return f'{prefix}{idx}X'

    protected = _PROTECT_RE.sub(_repl, text)
    protected = protected.replace('->', ' → ').replace('=>', ' ⇒ ')
    return protected, saved, prefix


def _restore_spans(text, saved, prefix):
    if not saved:
        return text
    pattern = re.compile(re.escape(prefix) + r'(\d+)X', re.IGNORECASE)

    def _repl(match):
        idx = int(match.group(1))
        return saved[idx] if 0 <= idx < len(saved) else match.group(0)

    return pattern.sub(_repl, text)


def _should_skip_line(original_line, protected_body, prefix):
    stripped = re.sub(re.escape(prefix) + r'\d+X', ' ', protected_body)
    words = re.findall(r'[A-Za-z]{2,}', stripped)
    if not words:
        return True
    non_code = re.sub(r'`[^`\n]+`|https?://\S+', ' ', original_line)
    cjk = len(re.findall(r'[\u4e00-\u9fff]', non_code))
    if cjk >= 12 and len(words) <= 2:
        return True
    if cjk >= 6 and len(words) <= 1:
        return True
    return False


def _translate_argos_line(line):
    if not line.strip():
        return line
    match = _LIST_PREFIX_RE.match(line)
    prefix_md = match.group(1) if match else ''
    body = line[len(prefix_md):] if match else line
    if not body.strip():
        return line
    protected, saved, ph_prefix = _protect_spans(body)
    if _should_skip_line(body, protected, ph_prefix):
        return line
    with _ARGOS_LOCK:
        translated = (_ARGOS_TRANSLATOR.translate(protected) or '').strip()
    if not translated:
        return line
    return f'{prefix_md}{_restore_spans(translated, saved, ph_prefix)}'


def _translate_argos_prose(text):
    out = []
    for line in text.splitlines():
        out.append('' if not line.strip() else _translate_argos_line(line))
    result = '\n'.join(out)
    if text.endswith('\n') and not result.endswith('\n'):
        result += '\n'
    return result


def translate_with_argos(text):
    _load_argos()
    text = (text or '').strip('\r\n')
    if not text.strip():
        return ''
    parts = _FENCE_RE.split(text)
    out = []
    for part in parts:
        if not part:
            continue
        if part.startswith('```') and part.endswith('```') and len(part) >= 6:
            if out and not out[-1].endswith('\n'):
                out.append('\n')
            out.append(part)
        else:
            out.append(_translate_argos_prose(part))
    return ''.join(out).strip()


def translate_text(text, engine):
    if engine == 'argos':
        return translate_with_argos(text)
    if not is_translatable(text):
        return text
    return translate_with_hunyuan(text)


def engine_health(engine):
    if engine == 'argos':
        try:
            _load_argos()
            return True, 'Argos en-zh', ''
        except Exception as exc:
            return False, 'Argos en-zh', str(exc)[:240]
    try:
        with urllib.request.urlopen(MODEL_HOST + '/health', timeout=1) as response:
            healthy = response.status == 200
        return healthy, 'Hunyuan-MT-7B', '' if healthy else '混元模型尚未就绪'
    except Exception as exc:
        return False, 'Hunyuan-MT-7B', str(exc)[:240]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def send_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path != '/health':
            self.send_json(404, {'ok': False, 'error': 'Not found'})
            return
        requested = urllib.parse.parse_qs(parsed.query).get('engine', [''])[0]
        if not requested:
            self.send_json(200, {'ok': True, 'engines': ['hunyuan', 'argos'], 'cachedItems': len(CACHE)})
            return
        engine = normalize_engine(requested)
        healthy, model, error = engine_health(engine)
        self.send_json(200, {
            'ok': healthy,
            'engine': engine,
            'model': model,
            'cachedItems': len(CACHE),
            **({'error': error} if error else {}),
        })

    def do_POST(self):
        try:
            if urllib.parse.urlsplit(self.path).path != '/translate':
                self.send_json(404, {'ok': False, 'error': 'Not found'})
                return
            length = int(self.headers.get('Content-Length', '0'))
            body = json.loads(self.rfile.read(min(length, 2_000_000)) or b'{}')
            text = str(body.get('text', ''))
            engine = normalize_engine(body.get('engine'))
            if not text:
                self.send_json(200, {'ok': True, 'translated': '', 'engine': engine})
                return
            if len(text) > 24000:
                self.send_json(400, {'ok': False, 'error': '翻译内容过长'})
                return
            cached = cache_get(text, engine)
            if cached:
                self.send_json(200, {'ok': True, 'translated': cached['translated'], 'engine': engine, 'cached': True})
                return
            with REQUEST_LOCKS[engine]:
                cached = cache_get(text, engine)
                if cached:
                    self.send_json(200, {'ok': True, 'translated': cached['translated'], 'engine': engine, 'cached': True})
                    return
                translated = translate_text(text, engine)
            cache_put(text, translated, engine)
            self.send_json(200, {'ok': True, 'translated': translated, 'engine': engine, 'cached': False})
        except Exception as exc:
            self.send_json(502, {'ok': False, 'error': str(exc)[:240]})


if __name__ == '__main__':
    load_cache()
    print('Local translation service (Hunyuan HY / Argos) ready on 127.0.0.1:%d' % PORT, flush=True)
    try:
        ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
    except KeyboardInterrupt:
        sys.exit(0)
