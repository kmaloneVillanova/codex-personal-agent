const id = key => document.getElementById(key);
const timeline = id("messages");
const trace = id("trace");
const input = id("message");
const send = id("send");
const approveButtons = new Map();
const day = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });
const hour = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: "UTC" });
let busy = false;

function make(tag, name, text) {
  const item = document.createElement(tag);
  if (name) item.className = name;
  if (text) item.textContent = text;
  return item;
}

function bubble(text, kind) {
  id("welcome")?.remove();
  const item = make("p", "bubble " + kind, text);
  timeline.append(item);
  timeline.scrollTop = timeline.scrollHeight;
  return item;
}

function setBusy(value) {
  busy = value;
  send.disabled = value;
  for (const button of approveButtons.values()) button.disabled = value || button.dataset.saved === "true";
}

function showTrace(event) {
  id("trace-empty").hidden = true;
  const item = make("li", "trace-" + event.phase);
  const labels = { call: "Tool call", result: "Observation", error: "Tool error" };
  item.append(make("span", "trace-phase", labels[event.phase]), make("code", "", event.tool), make("p", "", event.detail));
  trace.append(item);
  if (trace.childElementCount > 100) trace.firstElementChild.remove();
  trace.scrollTop = trace.scrollHeight;
}

function schedule(option) {
  const date = day.format(new Date(option.date + "T00:00:00Z"));
  const format = time => hour.format(new Date(option.date + "T" + time + ":00Z"));
  return date + " · " + format(option.start_time) + "–" + format(option.end_time) + " ET";
}

function showOptions(options) {
  if (!options.length) return;
  const list = make("div", "options");
  for (const option of options) {
    const item = make("article", "option");
    const actions = make("div", "option-actions");
    const isDemo = option.source === "campus";
    item.append(make("h3", "", option.title), make("p", "", schedule(option) +
      (option.estimatedEnd ? " (estimated end)" : "")), make("p", "", option.location));
    const approve = make("button", "", "Approve and add");
    approve.type = "button";
    approve.disabled = busy;
    approve.setAttribute("aria-label", "Approve and add " + option.title + " on " + option.date + " at " + option.start_time);
    approve.addEventListener("click", () => run("/api/approve", { optionId: option.id }, "Requesting calendar update…"));
    approveButtons.set(option.id, approve);
    actions.append(approve);
    if (isDemo) {
      actions.append(make("span", "", "Villanova demo · Fictional"));
    } else {
      const link = make("a", "", "Event source");
      link.href = option.sourceUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      actions.append(link);
    }
    item.append(actions);
    list.append(item);
  }
  timeline.append(list);
  timeline.scrollTop = timeline.scrollHeight;
}

async function run(path, body, loadingText) {
  if (busy) return;
  setBusy(true);
  id("trace-empty").hidden = false;
  id("trace-empty").textContent = "Waiting for a tool call…";
  const loading = bubble(loadingText, "agent");
  let complete = false;
  let usedTools = false;

  function handle(event) {
    if (event.type === "trace") {
      usedTools = true;
      showTrace(event);
    }
    if (event.type === "reply") {
      loading.remove();
      bubble(event.text, "agent");
      showOptions(event.options);
      complete = true;
    }
    if (event.type === "added") {
      loading.remove();
      bubble("Added “" + event.title + "” to your personal calendar.", "agent");
      const button = approveButtons.get(event.optionId);
      if (button) {
        button.dataset.saved = "true";
        button.textContent = "Added";
      }
      complete = true;
    }
    if (event.type === "error") throw new Error(event.text);
  }

  try {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error((await response.json()).error);
    let buffer = "";
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (line) handle(JSON.parse(line));
      }
    }
    if (!complete) throw new Error("The agent disconnected before finishing. Please try again.");
  } catch (error) {
    loading.remove();
    bubble(error.message || "The agent is unavailable. Please try again.", "agent error");
  } finally {
    if (!usedTools) id("trace-empty").textContent = "No tools were used for this request.";
    setBusy(false);
  }
}

id("composer").addEventListener("submit", event => {
  event.preventDefault();
  const message = input.value.trim();
  if (busy || !message) return;
  bubble(message, "user");
  input.value = "";
  run("/api/chat", { message }, "Working on your request…");
});

for (const button of document.querySelectorAll(".suggestions button")) {
  button.addEventListener("click", () => {
    input.value = button.textContent;
    id("composer").requestSubmit();
    input.focus();
  });
}

fetch("/api/config").then(response => response.json()).then(config => {
  id("campus-link").href = config.campusUrl;
  id("personal-link").href = config.personalUrl;
}).catch(() => {});
