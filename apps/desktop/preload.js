"use strict";

const { contextBridge, ipcRenderer } = require("electron");

let beforeCloseListener = null;
let beforeCloseFinished = null;
let activeCloseRequest = null;

async function flushCloseRequest(request) {
  if (activeCloseRequest !== request || request.state !== "waiting" || !beforeCloseListener) return;
  const listener = beforeCloseListener;
  request.state = "flushing";
  request.onFinished = beforeCloseFinished;
  let ok = false;
  try {
    await listener(request.purpose);
    ok = true;
  } catch {
    // Native confirmation keeps the window open when its draft queue cannot be saved.
  }
  request.state = "done";
  if (activeCloseRequest === request) {
    ipcRenderer.send("desktop:before-close-result", { requestId: request.requestId, ok });
  }
}
ipcRenderer.on("desktop:before-close", (_event, payload) => {
  if (typeof payload?.requestId !== "string" || payload.requestId.length > 64) return;
  const purpose = payload.purpose === "maintenance" ? "maintenance" : "quit";
  const request = { requestId: payload.requestId, purpose, onFinished: null, state: "waiting" };
  activeCloseRequest = request;
  // Startup can precede React's registration. Wait for the real flusher; the main
  // process retains its timeout if registration is missing or the save stalls.
  void flushCloseRequest(request);
});
ipcRenderer.on("desktop:before-close-finished", (_event, payload) => {
  if (!activeCloseRequest || activeCloseRequest.requestId !== payload?.requestId) return;
  const { onFinished } = activeCloseRequest;
  activeCloseRequest = null;
  onFinished?.();
});

/**
 * 仅暴露有限的本机数据操作。文件路径始终由主进程的文件对话框产生，
 * 渲染进程只拿到一次性 token，不能自行指定任意路径。
 */
contextBridge.exposeInMainWorld("mianjingbaoDesktop", {
  isDesktop: true,
  setTheme: (theme) => ipcRenderer.invoke("desktop:set-theme", theme),
  chooseDataDirectory: () => ipcRenderer.invoke("desktop:choose-data-directory"),
  switchDataDirectory: () => ipcRenderer.invoke("desktop:switch-data-directory"),
  openDataDirectory: () => ipcRenderer.invoke("desktop:open-data-directory"),
  openReportsDirectory: () => ipcRenderer.invoke("desktop:open-reports-directory"),
  openReport: (id) => ipcRenderer.invoke("desktop:open-report", id),
  onBeforeClose: (listener, onFinished) => {
    if (typeof listener !== "function") throw new TypeError("close listener must be a function");
    if (onFinished !== undefined && typeof onFinished !== "function") throw new TypeError("close completion must be a function");
    beforeCloseListener = listener;
    beforeCloseFinished = onFinished;
    if (activeCloseRequest) void flushCloseRequest(activeCloseRequest);
    return () => {
      if (beforeCloseListener === listener) {
        beforeCloseListener = null;
        beforeCloseFinished = null;
      }
    };
  },
  getDataInfo: () => ipcRenderer.invoke("desktop:data-info"),
  chooseDataFile: () => ipcRenderer.invoke("desktop:choose-data-file"),
  inspectDataFile: (token) => ipcRenderer.invoke("desktop:inspect-data-file", token),
  backupNow: () => ipcRenderer.invoke("desktop:backup"),
  importDataFile: (payload) => ipcRenderer.invoke("desktop:import-data-file", payload),
  restoreDataFile: (payload) => ipcRenderer.invoke("desktop:restore-data-file", payload),
  clearData: (payload) => ipcRenderer.invoke("desktop:clear-data", payload),
});
