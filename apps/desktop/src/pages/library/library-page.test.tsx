import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LibraryPage } from "./library-page";

const library = vi.hoisted(() => ({
  status: vi.fn().mockResolvedValue({
    status: "ok",
    databasePath: "C:\\data\\mianjingbao-v3.db",
    schemaVersion: 5,
    ownerId: "local_owner",
    counts: {
      resumes: 1,
      jobDescriptions: 0,
      analyses: 2,
      interviews: 0,
      trainingTasks: 3,
      reports: 4,
      history: 5,
      evidence: 6,
      memories: 7,
    },
    sourceDiverged: false,
    checkedAt: "2026-01-01T00:00:00.000+00:00",
  }),
  list: vi.fn().mockResolvedValue({
    libraries: [
      {
        id: "lib-a",
        name: "资料库 A",
        path: "C:\\libraries\\a",
        createdAt: "2026-01-01T00:00:00.000+00:00",
        lastOpenedAt: null,
        active: false,
        exists: true,
        available: true,
      },
      {
        id: "lib-current",
        name: "当前库",
        path: "C:\\libraries\\current",
        createdAt: "2026-01-01T00:00:00.000+00:00",
        lastOpenedAt: null,
        active: true,
        exists: true,
        available: true,
      },
    ],
    activeId: "lib-current",
    registryError: null,
  }),
  create: vi.fn(),
  register: vi.fn(),
  switchTo: vi.fn().mockResolvedValue({
    libraryId: "lib-a",
    name: "资料库 A",
    path: "C:\\libraries\\a",
    sessionRestored: true,
    sessionError: null,
    registrySaved: true,
    requiresReload: true,
  }),
  importLegacy: vi.fn(),
  previewBackup: vi.fn().mockResolvedValue({
    manifestSha256: "manifest1",
    formatVersion: 1,
    appVersion: "0.1.0",
    createdAt: "2026-01-01T00:00:00.000+00:00",
    schemaVersion: 5,
    databaseBytes: 4096,
    reportCount: 4,
    assetCount: 0,
    credentialsIncluded: false,
    workspaceIncluded: true,
    counts: {
      resumes: 1,
      jobDescriptions: 0,
      analyses: 2,
      interviews: 0,
      trainingTasks: 3,
      reports: 4,
      history: 5,
      evidence: 6,
      memories: 7,
    },
    structureValid: true,
  }),
  createBackup: vi.fn().mockResolvedValue({
    path: "C:\\backup.mjbbackup",
    bytes: 8192,
    sha256: "feedface",
    manifestSha256: "feedmanifest",
    schemaVersion: 5,
    reportCount: 4,
    assetCount: 0,
    credentialsIncluded: false,
    workspaceIncluded: true,
    counts: {
      resumes: 1,
      jobDescriptions: 0,
      analyses: 2,
      interviews: 0,
      trainingTasks: 3,
      reports: 4,
      history: 5,
      evidence: 6,
      memories: 7,
    },
  }),
  restoreBackup: vi.fn().mockResolvedValue({
    targetDir: "C:\\data\\library",
    databaseFile: "mianjingbao-v3.db",
    counts: {
      resumes: 1,
      jobDescriptions: 0,
      analyses: 2,
      interviews: 0,
      trainingTasks: 3,
      reports: 4,
      history: 5,
      evidence: 6,
      memories: 7,
    },
    reportCount: 4,
    credentialsRestored: false,
    workspaceRestored: false,
    preRestoreDir: "C:\\data\\.library.pre-restore-1",
    switchedCurrentLibrary: true,
  }),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  drainPreferenceWrites: vi.fn().mockResolvedValue(undefined),
  desktopFiles: {choose: vi.fn()},
  IpcError: class IpcError extends Error {},
  businessIpc: { library },
}));
vi.mock("@/i18n", () => {
  const t = (key: string) => key;
  return {
    useI18n: () => ({ t }),
    useOptionalI18n: () => ({ t, locale: "zh-CN", setLocale: async () => {} }),
    localizedError: (_error: unknown, fallback: string) => fallback,
  };
});

afterEach(() => {cleanup(); vi.clearAllMocks();});

it("lists libraries and switches to an available non-active library", async () => {
  render(<LibraryPage />);
  await screen.findByText("资料库 A");
  expect(screen.getByText("business.libraryActive")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "business.libraryActive" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "business.librarySwitch" }));
  await screen.findByText(/business.librarySwitched/);
  expect(library.switchTo).toHaveBeenCalledWith("lib-a");
  expect(screen.getByText("business.reloadWorkspace")).toBeInTheDocument();
});

it("creates a backup and restores only after preview and explicit replacement", async () => {
  render(<LibraryPage />);
  await screen.findByText("business.backupTitle");

  const backupPath = screen.getByLabelText("business.backupPath");
  fireEvent.change(backupPath, { target: { value: "C:\\backup.mjbbackup" } });
  fireEvent.click(screen.getByRole("button", { name: "business.backupCreate" }));
  await screen.findByText("business.backupDone");
  expect(screen.getByText("feedface")).toBeInTheDocument();
  expect(library.createBackup).toHaveBeenCalledWith({
    destPath: "C:\\backup.mjbbackup",
    includeCredentials: false,
    passphrase: undefined,
  });

  fireEvent.change(screen.getByLabelText("business.restorePath"), {
    target: { value: "C:\\backup.mjbbackup" },
  });
  const restore = screen.getByRole("button", { name: "business.restoreAction" });
  expect(restore).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "business.restorePreview" }));
  await waitFor(() => expect(library.previewBackup).toHaveBeenCalled());
  await screen.findByText("2026-01-01T00:00:00.000+00:00");
  expect(restore).toBeDisabled();

  fireEvent.click(screen.getByLabelText("business.restoreReplace"));
  expect(restore).not.toBeDisabled();
  fireEvent.click(restore);
  await screen.findByText("business.restoreDone");
  expect(library.restoreBackup).toHaveBeenCalledWith({
    backupPath: "C:\\backup.mjbbackup",
    expectedManifest: "manifest1",
    allowReplace: true,
    passphrase: undefined,
    restoreCredentials: false,
  });
  expect(screen.getByText("business.restoreReload")).toBeInTheDocument();
});

it("invalidates the preview and the replacement decision on a path change", async () => {
  render(<LibraryPage />);
  const path = await screen.findByLabelText("business.restorePath");
  fireEvent.change(path, {target:{value:"/a.mjbbackup"}});
  fireEvent.click(screen.getByRole("button", {name:"business.restorePreview"}));
  await screen.findByText("2026-01-01T00:00:00.000+00:00");
  const replace = screen.getByLabelText("business.restoreReplace");
  fireEvent.click(replace);
  expect(replace).toBeChecked();
  fireEvent.change(path,{target:{value:"/other.mjbbackup"}});
  expect(replace).not.toBeChecked();
  expect(screen.getByRole("button",{name:"business.restoreAction"})).toBeDisabled();
  expect(library.restoreBackup).not.toHaveBeenCalled();
});

it("lets users cancel archive and always migrates into a new location without credentials", async () => {
  library.register.mockResolvedValueOnce({warnings:[], switchResult:null});
  render(<LibraryPage />);
  fireEvent.change(await screen.findByLabelText("business.libraryName"),{target:{value:"Next"}});
  fireEvent.change(screen.getByLabelText("business.libraryPath"),{target:{value:"/new"}});
  fireEvent.change(screen.getByLabelText("business.backupPath"),{target:{value:"/a.mjbbackup"}});
  fireEvent.click(screen.getByText("desktop.transferTitle"));
  fireEvent.click(screen.getByRole("button",{name:"desktop.resetLibrary"}));
  fireEvent.click(await screen.findByText("common.cancel"));
  expect(library.createBackup).not.toHaveBeenCalled();
  expect(library.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"desktop.copyLibrary"}));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(dialog.querySelectorAll("button")[1]);
  await waitFor(() => expect(library.register).toHaveBeenCalledWith({name:"Next",path:"/new",switchTo:true}));
  expect(library.createBackup).toHaveBeenCalledWith({destPath:"/a.mjbbackup",includeCredentials:false});
  expect(library.restoreBackup).toHaveBeenCalledWith({backupPath:"C:\\backup.mjbbackup",
    targetDir:"/new",expectedManifest:"feedmanifest",allowReplace:false,restoreCredentials:false});
});
