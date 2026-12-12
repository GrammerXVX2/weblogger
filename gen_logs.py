"""Generate a diverse traffic farm against the local WebLogger stand.

Covers: 2xx short/long, streaming, 401 (bad key), 404 (bad model), 400 (bad body),
tool-loop turn grouping (3 sequential requests with same turn_id), thinking-only
answers, big prompts. Uses only stdlib.
"""
import json, time, urllib.request, urllib.error, sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
BASE = "http://127.0.0.1:9181"
KEY = json.load(open(r"C:\Users\Артём\.zcode\workspace\1797062911674-37cef488-4eb6-4258-b077-7b72558d9552\e2e_key.json"))["api_key"]

def post(path, body, key=KEY, ct="application/json", timeout=120):
    req = urllib.request.Request(BASE + path, data=body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=True).encode(),
                                 headers={"Content-Type": ct, "x-api-key": key}, method="POST")
    try:
        r = urllib.request.urlopen(req, timeout=timeout)
        r.read()
        return r.status
    except urllib.error.HTTPError as e:
        e.read()
        return e.code

def msg(text, mt=60, stream=False, model="glm-5.2", turn_id=None):
    b = {"model": model, "max_tokens": mt,
         "messages": [{"role": "user", "content": [{"type": "text", "text": text}]}],
         "stream": stream}
    if turn_id:
        b["metadata"] = {"user_id": json.dumps({"turn_id": turn_id})}
    return b

print("1. успехи короткие:")
for q in ["Что такое Docker?", "Столица Японии?", "2+3?", "Переведи: hello", "Синоним к слову быстрый"]:
    print("  ", post("/v1/messages", msg(q, 50)), q)
    time.sleep(0.3)

print("2. стримы:")
print("  ", post("/v1/messages", msg("Расскажи в двух словах про Kubernetes", 120, stream=True)), "stream-k8s")
print("  ", post("/v1/messages", msg("Стрим: посчитай от 1 до 5", 80, stream=True)), "stream-count")
time.sleep(0.5)

print("3. ошибки:")
print("  ", post("/v1/messages", msg("тест", 20), key="sk-lp-wrongkey000000"), "401 bad key")
print("  ", post("/v1/messages", msg("тест", 20, model="no-such-model-xyz")), "404 bad model")
print("  ", post("/v1/messages", b"{broken json"), "400 bad json")
print("  ", post("/v1/messages", {"model": "glm-5.2", "max_tokens": 10, "messages": []}), "400 empty messages")
print("  ", post("/v1/messages", msg("тест", 20), key=KEY, ct="text/plain"), "415 wrong ct")

print("4. tool-loop ход (3 запроса с одним turn_id):")
tid = "e2e-toolloop-1"
print("  ", post("/v1/messages", msg("Прочитай файл /etc/hostname", 80, turn_id=tid)), "turn 1")
time.sleep(0.4)
tool_result = {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "t800"}]}
b = {"model": "glm-5.2", "max_tokens": 80, "messages": [
    {"role": "user", "content": [{"type": "text", "text": "Прочитай файл /etc/hostname"}]},
    {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "read_file", "input": {"path": "/etc/hostname"}}]},
    tool_result], "stream": False,
    "metadata": {"user_id": json.dumps({"turn_id": tid})}}
print("  ", post("/v1/messages", b), "turn 2")
b2 = dict(b); b2["messages"] = b["messages"] + [
    {"role": "assistant", "content": [{"type": "tool_use", "id": "t2", "name": "bash", "input": {"cmd": "whoami"}}]},
    {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t2", "content": "artem"}]}]
print("  ", post("/v1/messages", b2), "turn 3")
time.sleep(0.5)

print("5. длинный промпт и thinking-ответ:")
long_q = "Объясни подробно, " * 40 + "как работает DNS"
print("  ", post("/v1/messages", msg(long_q, 200)), "long prompt")
time.sleep(1)

print("DONE")
