const TOPIC_LABELS = {
  delivery: "Доставка",
  pricing: "Стоимость",
  other: "Другое",
};

const form = document.querySelector("#triage-form");
const textarea = document.querySelector("#message");
const submitBtn = document.querySelector("#submit-btn");
const clearBtn = document.querySelector("#clear-btn");
const statusPanel = document.querySelector("#status-panel");
const statusMessage = document.querySelector("#status-message");
const topicWrap = document.querySelector("#topic-wrap");
const topicValue = document.querySelector("#topic-value");
const draftBlock = document.querySelector("#draft-block");
const draftValue = document.querySelector("#draft-value");
const copyBtn = document.querySelector("#copy-btn");

let activeController = null;
let latestRequestId = 0;

function clearResultContent() {
  topicValue.textContent = "";
  topicValue.className = "topic-badge";
  topicWrap.hidden = true;
  draftValue.value = "";
  draftBlock.hidden = true;
  copyBtn.textContent = "Копировать";
  statusPanel.className = "panel";
}

function renderNotice(message, variant = "warning") {
  clearResultContent();
  statusPanel.hidden = false;
  statusPanel.className = variant ? `panel ${variant}` : "panel";
  statusMessage.textContent = message;
}

function renderReady(topic, draft) {
  clearResultContent();
  statusPanel.hidden = false;
  statusMessage.textContent = "Черновик готов — проверьте перед отправкой клиенту";
  topicValue.textContent = TOPIC_LABELS[topic] || "Другое";
  topicValue.className = `topic-badge topic-${TOPIC_LABELS[topic] ? topic : "other"}`;
  topicWrap.hidden = false;
  draftValue.value = draft;
  draftBlock.hidden = false;
}

copyBtn.addEventListener("click", async () => {
  if (!draftValue.value) return;
  try {
    await navigator.clipboard.writeText(draftValue.value);
    copyBtn.textContent = "Скопировано";
    setTimeout(() => { copyBtn.textContent = "Копировать"; }, 1500);
  } catch {
    draftValue.select();
  }
});

clearBtn.addEventListener("click", () => {
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
  latestRequestId++;
  submitBtn.disabled = false;
  textarea.value = "";
  clearResultContent();
  statusPanel.hidden = true;
  textarea.focus();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = textarea.value;

  if (text.trim().length === 0) {
    renderNotice("Введите текст заявки — пустое сообщение нельзя разобрать.", "error");
    return;
  }

  if (activeController) activeController.abort();
  const controller = new AbortController();
  activeController = controller;
  const requestId = ++latestRequestId;

  submitBtn.disabled = true;
  renderNotice("Разбираю заявку...", "");

  try {
    const reply = await fetch("/api/triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });

    const data = await reply.json().catch(() => null);
    if (requestId !== latestRequestId) return;

    if (reply.status === 400 || data?.status === "invalid_input") {
      renderNotice("Введите непустой текст заявки.", "error");
      return;
    }

    if (reply.ok && data?.status === "ready" && data.topic && data.draft) {
      renderReady(data.topic, data.draft);
      return;
    }

    renderNotice(
      "Авторазбор не сработал — требуется ручная проверка заявки. Предыдущий черновик очищен, клиенту ничего не отправлено.",
      "warning"
    );
  } catch (err) {
    if (err?.name === "AbortError" || requestId !== latestRequestId) return;
    renderNotice(
      "Не удалось связаться с сервером — разберите заявку вручную. Предыдущий черновик очищен.",
      "warning"
    );
  } finally {
    if (requestId === latestRequestId) {
      submitBtn.disabled = false;
      activeController = null;
    }
  }
});
