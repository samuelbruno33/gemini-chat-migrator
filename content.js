const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Matches only valid individual chat URLs (supports multi-account paths like /u/1/app/...)
const CHAT_PATH_REGEX = /^(\/u\/\d+)?\/app\/[a-zA-Z0-9_-]+$/;
const MAX_CHUNK_CHARS = 65000;

let isWorkerRunning = false;

async function updateStatus(text) {
  await browser.storage.local.set({ progressText: text });
}

function getBaseAppPath() {
  const match = window.location.pathname.match(/^(\/u\/\d+)?\/app/);
  return match ? match[0] : "/app";
}

// ==========================================
// PART 1: READ-ONLY EXPORT (SOURCE ACCOUNT)
// ==========================================

async function ensureSidebarOpen() {
  const existingLinks = collectSidebarChatLinks();
  if (existingLinks.length > 0) return;

  // Only click the main navigation toggle; explicitly forbid destructive/write actions
  const forbidden = /(delete|remove|rename|edit|send|trash|elimina|rimuovi|rinomina|modifica|invia|cestino|supprimer|löschen|eliminar)/i;
  const candidates = document.querySelectorAll('button[aria-label*="Menu"], button[aria-label*="menu"]');

  for (const btn of candidates) {
    const label = btn.getAttribute("aria-label") || "";
    if (!forbidden.test(label)) {
      btn.click();
      await sleep(1200);
      break;
    }
  }
}

function collectSidebarChatLinks() {
  const seen = new Map();
  const anchors = document.querySelectorAll('a[href*="/app/"]');

  anchors.forEach((a) => {
    try {
      const urlObj = new URL(a.href, window.location.origin);
      if (urlObj.origin !== window.location.origin) return;
      if (!CHAT_PATH_REGEX.test(urlObj.pathname)) return;

      const cleanUrl = urlObj.origin + urlObj.pathname;
      if (!seen.has(cleanUrl)) {
        const rawTitle = (a.innerText || "").split("\n")[0].trim();
        seen.set(cleanUrl, {
          url: cleanUrl,
          path: urlObj.pathname,
          title: rawTitle || "Untitled Chat"
        });
      }
    } catch {
      // Ignore malformed links
    }
  });

  return Array.from(seen.values());
}

async function scrollSidebarToBottom() {
  let previousCount = 0;
  let stableRounds = 0;

  while (stableRounds < 3) {
    const { mode } = await browser.storage.local.get("mode");
    if (mode !== "export") return [];

    const anchors = Array.from(document.querySelectorAll('a[href*="/app/"]')).filter((a) => {
      try {
        return CHAT_PATH_REGEX.test(new URL(a.href, window.location.origin).pathname);
      } catch {
        return false;
      }
    });

    if (anchors.length === previousCount) {
      stableRounds++;
    } else {
      stableRounds = 0;
      previousCount = anchors.length;
    }

    const lastAnchor = anchors[anchors.length - 1];
    if (lastAnchor) {
      lastAnchor.scrollIntoView({ behavior: "instant", block: "end" });
    }

    await updateStatus(`Scanning sidebar... Found ${anchors.length} chats.`);
    await sleep(1400);
  }

  return collectSidebarChatLinks();
}

// Walks up from the first message node to locate Gemini's actual scroll container
function findChatScrollContainer() {
  const sampleNode = document.querySelector("user-query, model-response");
  let el = sampleNode ? sampleNode.parentElement : null;

  while (el && el !== document.body) {
    const style = window.getComputedStyle(el);
    const canScrollY = style.overflowY === "auto" || style.overflowY === "scroll";
    if (canScrollY && el.scrollHeight > el.clientHeight + 20) {
      return el;
    }
    el = el.parentElement;
  }

  return document.querySelector("infinite-scroller") || document.scrollingElement || document.documentElement;
}

function hasActiveLoadingSpinner() {
  return Boolean(
    document.querySelector('mat-spinner, mat-progress-spinner, [role="progressbar"]')
  );
}

// Jumps to the top repeatedly until the very first prompt in long chats is loaded
async function loadFullConversationFromTop(chatTitle, index, total) {
  let stableRounds = 0;
  let lastCount = 0;
  let lastFirstSignature = "";
  const maxJumps = 120;

  for (let jump = 0; jump < maxJumps; jump++) {
    const { mode } = await browser.storage.local.get("mode");
    if (mode !== "export") return false;

    const scroller = findChatScrollContainer();
    const nodes = document.querySelectorAll("user-query, model-response");
    const currentCount = nodes.length;
    const firstSignature = nodes[0] ? nodes[0].innerText.trim().slice(0, 140) : "";

    await updateStatus(
      `Reading chat ${index + 1}/${total} ("${chatTitle}"): scrolling to first prompt (${currentCount} messages loaded)...`
    );

    if (scroller) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    }
    if (nodes[0]) {
      nodes[0].scrollIntoView({ behavior: "instant", block: "start" });
    }

    await sleep(1200);

    let spinnerWait = 0;
    while (hasActiveLoadingSpinner() && spinnerWait < 10) {
      await sleep(500);
      spinnerWait++;
    }

    const updatedNodes = document.querySelectorAll("user-query, model-response");
    const updatedCount = updatedNodes.length;
    const updatedFirstSignature = updatedNodes[0]
      ? updatedNodes[0].innerText.trim().slice(0, 140)
      : "";

    const nothingNewLoaded =
      updatedCount === lastCount &&
      updatedFirstSignature === lastFirstSignature &&
      updatedCount === currentCount;

    if (nothingNewLoaded) {
      stableRounds++;
      if (stableRounds >= 3) break;
    } else {
      stableRounds = 0;
      lastCount = updatedCount;
      lastFirstSignature = updatedFirstSignature;
    }
  }

  return true;
}

function extractCurrentConversationTurns() {
  const turns = [];
  const nodes = document.querySelectorAll("user-query, model-response");

  nodes.forEach((node) => {
    const isUser = node.tagName.toLowerCase() === "user-query";
    const role = isUser ? "User" : "Gemini";

    const contentEl = isUser
      ? node.querySelector(".query-text, [class*='query-text']")
      : node.querySelector("message-content, .markdown");

    const text = (contentEl ? contentEl.innerText : node.innerText || "").trim();
    if (text) {
      turns.push({ role, text });
    }
  });

  return turns;
}

async function waitForMessagesToAppear(timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (document.querySelector("user-query, model-response")) return true;
    await sleep(500);
  }
  return false;
}

async function runExport() {
  if (isWorkerRunning) return;
  isWorkerRunning = true;

  try {
    const state = await browser.storage.local.get(["mode", "exportQueue", "exportIndex", "exportedChats"]);
    if (state.mode !== "export") return;

    let queue = state.exportQueue || [];
    let index = state.exportIndex || 0;
    let exported = state.exportedChats || [];

    // Step A: scan sidebar once and store all read-only chat URLs
    if (queue.length === 0) {
      await sleep(2000);
      await ensureSidebarOpen();
      queue = await scrollSidebarToBottom();

      const check = await browser.storage.local.get("mode");
      if (check.mode !== "export") return;

      if (queue.length === 0) {
        await browser.storage.local.set({
          mode: "idle",
          progressText: "No chats found in the sidebar. Open the left sidebar menu and try again."
        });
        return;
      }

      index = 0;
      await browser.storage.local.set({ exportQueue: queue, exportIndex: 0 });
    }

    // Step B: check completion
    if (index >= queue.length) {
      await browser.storage.local.set({
        mode: "idle",
        exportQueue: [],
        exportIndex: 0,
        progressText: `Export complete! Read ${exported.length} chats (read-only, no changes made). Click "Download Backup JSON".`
      });
      return;
    }

    const currentChat = queue[index];

    // Navigate via standard GET URL navigation (strictly read-only)
    if (window.location.pathname !== currentChat.path) {
      await updateStatus(`Opening chat ${index + 1}/${queue.length}: "${currentChat.title}"...`);
      window.location.href = currentChat.url;
      return;
    }

    const loaded = await waitForMessagesToAppear();
    if (loaded) {
      const completed = await loadFullConversationFromTop(currentChat.title, index, queue.length);
      if (!completed) return;

      const messages = extractCurrentConversationTurns();
      if (messages.length > 0) {
        exported.push({
          title: currentChat.title,
          url: currentChat.url,
          messageCount: messages.length,
          exportedAt: new Date().toISOString(),
          messages
        });
      }
    }

    await browser.storage.local.set({
      exportedChats: exported,
      exportIndex: index + 1
    });

    await sleep(1200);
    isWorkerRunning = false;
    runExport();
  } finally {
    isWorkerRunning = false;
  }
}

// ==========================================
// PART 2: IMPORT (TARGET ACCOUNT)
// ==========================================

function getInputBox() {
  return document.querySelector('div[contenteditable="true"][role="textbox"]');
}

async function waitForInputBox(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const box = getInputBox();
    if (box) return box;
    await sleep(400);
  }
  return null;
}

function getSendButton() {
  return (
    document.querySelector(".send-button") ||
    document.querySelector('button[aria-label*="Send"]') ||
    document.querySelector('button[aria-label*="Invia"]') ||
    document.querySelector('button[aria-label*="Enviar"]') ||
    document.querySelector('button[aria-label*="Envoyer"]') ||
    document.querySelector('button[aria-label*="Senden"]') ||
    document.querySelector('button:has(mat-icon[fonticon="send"])')
  );
}

function isGenerating() {
  return Boolean(
    document.querySelector('button[aria-label*="Stop"]') ||
    document.querySelector('button[aria-label*="Interrompi"]') ||
    document.querySelector('button[aria-label*="Detener"]') ||
    document.querySelector('button[aria-label*="Arrêter"]') ||
    document.querySelector('button[aria-label*="Anhalten"]') ||
    document.querySelector('button:has(mat-icon[fonticon="stop"])')
  );
}

async function waitForGenerationComplete() {
  for (let i = 0; i < 12; i++) {
    if (isGenerating()) break;
    await sleep(500);
  }
  while (isGenerating()) {
    await sleep(1000);
  }
  await sleep(1500);
}

async function openNewChat() {
  const basePath = getBaseAppPath();
  if (window.location.pathname !== basePath) {
    const newChatBtn =
      document.querySelector(`a[href="${basePath}"]`) ||
      document.querySelector('button[aria-label*="New chat"]') ||
      document.querySelector('button[aria-label*="Nuova chat"]');

    if (newChatBtn) {
      newChatBtn.click();
      // Wait up to 5s for SPA navigation back to /app so we never reuse an old chatId
      const start = Date.now();
      while (Date.now() - start < 5000) {
        if (window.location.pathname === basePath) {
          await sleep(800);
          return true;
        }
        await sleep(300);
      }
    }

    window.location.href = window.location.origin + basePath;
    return false;
  }
  return true;
}

function getWizData() {
  const wiz = window.wrappedJSObject?.WIZ_global_data || window.WIZ_global_data;
  if (wiz?.SNlM0e) {
    return {
      at: wiz.SNlM0e,
      bl: wiz.cfb2h || "",
      sid: wiz.FdrFJe || ""
    };
  }

  const html = document.documentElement.innerHTML;
  const extract = (key) => {
    const match = html.match(new RegExp(`"${key}":"([^"]+)"`));
    return match ? match[1] : "";
  };

  return {
    at: extract("SNlM0e"),
    bl: extract("cfb2h"),
    sid: extract("FdrFJe")
  };
}

async function waitForChatId(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const match = window.location.pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) return match[1];
    await sleep(400);
  }
  return null;
}

async function renameChatViaApi(chatId, newTitle) {
  const { at, bl, sid } = getWizData();
  if (!at) throw new Error("XSRF token (SNlM0e) not found.");

  const accountMatch = window.location.pathname.match(/^(\/u\/\d+)/);
  const accountPrefix = accountMatch ? accountMatch[1] : "";

  const cleanId = chatId.replace(/^c_/, "");
  const sourcePath = `${accountPrefix}/app/${cleanId}`;

  const params = new URLSearchParams({
    rpcids: "MUAZcd",
    "source-path": sourcePath,
    bl,
    "f.sid": sid,
    hl: document.documentElement.lang || "en",
    _reqid: String(Math.floor(100000 + Math.random() * 900000)),
    rt: "c"
  });

  const innerPayload = JSON.stringify([
    null,
    [["title"]],
    [`c_${cleanId}`, newTitle]
  ]);

  const fReq = JSON.stringify([
    [["MUAZcd", innerPayload, null, "generic"]]
  ]);

  const body = new URLSearchParams({
    "f.req": fReq,
    at
  });

  const res = await fetch(
    `https://gemini.google.com${accountPrefix}/_/BardChatUi/data/batchexecute?${params.toString()}`,
    {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=utf-8",
        "x-same-domain": "1"
      },
      body: body.toString()
    }
  );

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while renaming chat`);
  }

  return await res.text();
}

function splitMessagesIntoChunks(messages, maxChars = MAX_CHUNK_CHARS) {
  const chunks = [];
  let current = "";

  const formattedTurns = (messages || []).map((m) => {
    const normalizedRole = m.role === "Utente" ? "User" : m.role;
    return `### ${normalizedRole}:\n${m.text}`;
  });

  for (const turn of formattedTurns) {
    const separator = current ? "\n\n---\n\n" : "";

    if (current.length + separator.length + turn.length <= maxChars) {
      current += separator + turn;
      continue;
    }

    if (current) {
      chunks.push(current);
      current = "";
    }

    // If a single message exceeds maxChars, split on newlines when possible
    if (turn.length > maxChars) {
      let remaining = turn;
      while (remaining.length > maxChars) {
        let splitAt = remaining.lastIndexOf("\n", maxChars);
        if (splitAt < maxChars * 0.5) splitAt = maxChars;
        chunks.push(remaining.slice(0, splitAt).trim());
        remaining = remaining.slice(splitAt).trim();
      }
      current = remaining;
    } else {
      current = turn;
    }
  }

  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : ["(Empty conversation)"];
}

function buildChunkPrompt(safeTitle, chunkText, partIndex, totalParts) {
  if (totalParts === 1) {
    return (
      `Chat Title: "${safeTitle}"\n\n` +
      `Treat the archived conversation below as prior context so I can continue from where we left off. ` +
      `Reply ONLY with: "Archive loaded: ${safeTitle}".\n\n` +
      `=== ARCHIVED CONVERSATION START ===\n` +
      `${chunkText}\n` +
      `=== ARCHIVED CONVERSATION END ===`
    );
  }

  const partNum = partIndex + 1;

  if (partIndex === 0) {
    return (
      `Chat Title: "${safeTitle}" (Part 1/${totalParts})\n\n` +
      `I am loading an archived conversation in ${totalParts} parts as prior context. ` +
      `Reply ONLY with: "OK 1/${totalParts}".\n\n` +
      `=== PART 1/${totalParts} ===\n${chunkText}`
    );
  }

  if (partNum < totalParts) {
    return (
      `Chat Title: "${safeTitle}" (Part ${partNum}/${totalParts})\n` +
      `Reply ONLY with: "OK ${partNum}/${totalParts}".\n\n` +
      `=== PART ${partNum}/${totalParts} ===\n${chunkText}`
    );
  }

  return (
    `Chat Title: "${safeTitle}" (Final Part ${totalParts}/${totalParts})\n` +
    `All archived context is now loaded so I can continue from where we left off. ` +
    `Reply ONLY with: "Archive loaded: ${safeTitle}".\n\n` +
    `=== PART ${totalParts}/${totalParts} ===\n${chunkText}`
  );
}

async function sendMessageToCurrentChat(text) {
  const box = await waitForInputBox();
  if (!box) throw new Error("Input textbox not found on page.");

  box.focus();
  box.innerText = text;
  box.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true }));
  await sleep(800);

  const sendBtn = getSendButton();
  if (!sendBtn || sendBtn.disabled) throw new Error("Send button not active.");
  sendBtn.click();

  await waitForGenerationComplete();
}

async function runImport() {
  if (isWorkerRunning) return;
  isWorkerRunning = true;

  try {
    const state = await browser.storage.local.get([
      "mode",
      "importQueue",
      "currentIndex",
      "splitLongChats"
    ]);
    if (state.mode !== "import" || !Array.isArray(state.importQueue)) return;

    const { importQueue, currentIndex } = state;
    const shouldSplit = state.splitLongChats !== false;

    if (currentIndex >= importQueue.length) {
      await browser.storage.local.set({
        mode: "idle",
        importQueue: [],
        currentIndex: 0,
        progressText: `Migration complete! Imported ${importQueue.length} chats.`
      });
      return;
    }

    await sleep(2000);
    const chat = importQueue[currentIndex];
    const safeTitle = (chat.title || `Imported Chat ${currentIndex + 1}`).trim();
    const allChunks = splitMessagesIntoChunks(chat.messages, MAX_CHUNK_CHARS);
    const chunks = shouldSplit ? allChunks : [allChunks[0]];

    const ready = await openNewChat();
    if (!ready) return;

    for (let p = 0; p < chunks.length; p++) {
      const check = await browser.storage.local.get("mode");
      if (check.mode !== "import") return;

      const partSuffix = chunks.length > 1 ? ` (part ${p + 1}/${chunks.length})` : "";
      await updateStatus(
        `Importing ${currentIndex + 1}/${importQueue.length}: "${safeTitle}"${partSuffix}...`
      );

      const promptText = buildChunkPrompt(safeTitle, chunks[p], p, chunks.length);
      await sendMessageToCurrentChat(promptText);

      if (p < chunks.length - 1) {
        await sleep(1500);
      }
    }

    // Rename the newly created chat via internal API after all chunks finish
    const newChatId = await waitForChatId();
    if (newChatId) {
      try {
        await updateStatus(`Renaming ${currentIndex + 1}/${importQueue.length}: "${safeTitle}"...`);
        await renameChatViaApi(newChatId, safeTitle);
      } catch (renameErr) {
        console.warn(`Rename failed for "${safeTitle}":`, renameErr);
      }
    }

    await browser.storage.local.set({ currentIndex: currentIndex + 1 });
    await sleep(3000);

    isWorkerRunning = false;
    runImport();
  } catch (err) {
    await browser.storage.local.set({
      mode: "idle",
      progressText: `Import error: ${err.message}`
    });
  } finally {
    isWorkerRunning = false;
  }
}

// ==========================================
// MESSAGE LISTENER & AUTO-RESUME
// ==========================================

browser.runtime.onMessage.addListener((msg) => {
  if (msg.action === "START_EXPORT") {
    browser.storage.local.set({ exportQueue: [], exportIndex: 0 }).then(runExport);
  }
  if (msg.action === "START_IMPORT") {
    runImport();
  }
});

(async () => {
  const { mode } = await browser.storage.local.get("mode");
  if (mode === "export") runExport();
  if (mode === "import") runImport();
})();