const exportBtn = document.getElementById("exportBtn");
const downloadBtn = document.getElementById("downloadBtn");
const loadFileBtn = document.getElementById("loadFileBtn");
const fileInput = document.getElementById("fileInput");
const loadedFileInfo = document.getElementById("loadedFileInfo");
const splitLongChatsCheckbox = document.getElementById("splitLongChats");
const importBtn = document.getElementById("importBtn");
const stopBtn = document.getElementById("stopBtn");
const clearBtn = document.getElementById("clearBtn");
const statusDiv = document.getElementById("status");

const isFullTab = new URLSearchParams(window.location.search).get("tab") === "1";
if (isFullTab) {
  document.body.classList.add("full-tab");
}

let loadedChats = [];

async function findGeminiTab() {
  const activeTabs = await browser.tabs.query({ active: true, currentWindow: true });
  if (activeTabs[0]?.url?.includes("gemini.google.com")) {
    return activeTabs[0];
  }
  const geminiTabs = await browser.tabs.query({ url: "https://gemini.google.com/*" });
  return geminiTabs[0] || null;
}

async function refreshUI() {
  const data = await browser.storage.local.get([
    "exportedChats",
    "loadedFileName",
    "mode",
    "progressText",
    "splitLongChats"
  ]);

  if (typeof data.splitLongChats === "boolean") {
    splitLongChatsCheckbox.checked = data.splitLongChats;
  }

  const storedChats = Array.isArray(data.exportedChats) ? data.exportedChats : [];
  loadedChats = storedChats;
  const count = loadedChats.length;

  if (count > 0) {
    downloadBtn.disabled = false;
    downloadBtn.textContent = `Download Backup JSON (${count} chats)`;
    const sourceLabel = data.loadedFileName ? ` (${data.loadedFileName})` : " (from memory)";
    loadedFileInfo.textContent = `Ready: ${count} chats loaded${sourceLabel}.`;
  } else {
    downloadBtn.disabled = true;
    downloadBtn.textContent = "Download Backup JSON (0 chats)";
    loadedFileInfo.textContent = "No backup file loaded yet.";
  }

  const isBusy = data.mode && data.mode !== "idle";

  if (isBusy) {
    stopBtn.style.display = "block";
    exportBtn.disabled = true;
    loadFileBtn.disabled = true;
    importBtn.disabled = true;
    clearBtn.disabled = true;
    splitLongChatsCheckbox.disabled = true;
    statusDiv.textContent = data.progressText || "Operation in progress...";
  } else {
    stopBtn.style.display = "none";
    exportBtn.disabled = false;
    loadFileBtn.disabled = false;
    clearBtn.disabled = false;
    splitLongChatsCheckbox.disabled = false;
    importBtn.disabled = count === 0;
    if (data.progressText) {
      statusDiv.textContent = data.progressText;
    }
  }
}

splitLongChatsCheckbox.addEventListener("change", async () => {
  await browser.storage.local.set({ splitLongChats: splitLongChatsCheckbox.checked });
});

// Opens a full tab when inside the popup so Firefox does not close the window during file selection
loadFileBtn.addEventListener("click", async () => {
  if (!isFullTab) {
    await browser.tabs.create({
      url: browser.runtime.getURL("popup.html?tab=1")
    });
    window.close();
    return;
  }
  fileInput.value = "";
  fileInput.click();
});

fileInput.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const text = await file.text();
    const data = JSON.parse(text);

    if (!Array.isArray(data) || data.length === 0 || !Array.isArray(data[0].messages)) {
      throw new Error("Invalid backup JSON format. Expected an exported chat array.");
    }

    loadedChats = data;
    await browser.storage.local.set({
      exportedChats: loadedChats,
      loadedFileName: file.name,
      progressText: `Loaded ${loadedChats.length} chats from "${file.name}". Ready to import.`
    });
    refreshUI();
  } catch (err) {
    statusDiv.textContent = "File error: " + err.message;
  }
});

exportBtn.addEventListener("click", async () => {
  const tab = await findGeminiTab();
  if (!tab) {
    statusDiv.textContent = "Open gemini.google.com first in a browser tab.";
    return;
  }

  await browser.tabs.update(tab.id, { active: true });
  await browser.storage.local.set({
    mode: "export",
    exportedChats: [],
    loadedFileName: "",
    progressText: "Starting sidebar scan..."
  });

  browser.tabs.sendMessage(tab.id, { action: "START_EXPORT" }).catch(() => {
    browser.tabs.reload(tab.id);
  });
  refreshUI();
});

downloadBtn.addEventListener("click", async () => {
  const { exportedChats } = await browser.storage.local.get("exportedChats");
  if (!exportedChats || exportedChats.length === 0) return;

  const blob = new Blob([JSON.stringify(exportedChats, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `gemini_chats_backup_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

importBtn.addEventListener("click", async () => {
  if (loadedChats.length === 0) return;

  await browser.storage.local.set({
    mode: "import",
    importQueue: loadedChats,
    currentIndex: 0,
    splitLongChats: splitLongChatsCheckbox.checked,
    progressText: "Starting import into target account..."
  });

  const tab = await findGeminiTab();
  if (tab) {
    await browser.tabs.update(tab.id, { active: true });
    browser.tabs.sendMessage(tab.id, { action: "START_IMPORT" }).catch(() => {
      browser.tabs.reload(tab.id);
    });
  } else {
    await browser.tabs.create({ url: "https://gemini.google.com/app" });
  }

  refreshUI();
});

stopBtn.addEventListener("click", async () => {
  await browser.storage.local.set({
    mode: "idle",
    progressText: "Operation stopped by user."
  });
  refreshUI();
});

clearBtn.addEventListener("click", async () => {
  loadedChats = [];
  fileInput.value = "";
  await browser.storage.local.clear();
  statusDiv.textContent = "Extension storage cleared.";
  refreshUI();
});

browser.storage.onChanged.addListener(refreshUI);
refreshUI();