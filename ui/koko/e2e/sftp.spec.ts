import type { Page, WebSocketRoute } from "playwright/test";

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "playwright/test";
import { encodeSftpBinaryFrame, parseSftpBinaryFrame } from "../composables/sftp/core/codec";

interface SftpEntry {
  name: string;
  size: string;
  perm: string;
  mod_time: string;
  type: string;
  is_dir: boolean;
}

interface SftpRequest {
  id: string;
  type: "SFTP_DATA";
  cmd: string;
  data?: string;
  raw?: Uint8Array;
}

interface MockSftpServer {
  commands: SftpRequest[];
  connectionTokenBodies: Record<string, unknown>[];
  websocketUrls: string[];
}

const rootEntries: SftpEntry[] = [
  {
    name: "docs",
    size: "",
    perm: "drwxr-xr-x",
    mod_time: "2026-08-17T08:00:00Z",
    type: "directory",
    is_dir: true
  },
  {
    name: ".env",
    size: "12",
    perm: "-rw-------",
    mod_time: "2026-08-17T08:01:00Z",
    type: "file",
    is_dir: false
  },
  {
    name: "release.txt",
    size: "7",
    perm: "-rw-r--r--",
    mod_time: "2026-08-17T08:02:00Z",
    type: "file",
    is_dir: false
  }
];

const docsEntries: SftpEntry[] = [
  {
    name: "guide.md",
    size: "24",
    perm: "-rw-r--r--",
    mod_time: "2026-08-17T08:03:00Z",
    type: "file",
    is_dir: false
  }
];

function cloneEntries(entries: SftpEntry[]) {
  return entries.map((entry) => ({ ...entry }));
}

function parentPath(path: string) {
  const normalized = path.replace(/\/+$/, "") || "/";
  const separator = normalized.lastIndexOf("/");
  return separator <= 0 ? "/" : normalized.slice(0, separator);
}

function baseName(path: string) {
  return path.replace(/\/+$/, "").split("/").at(-1) || "";
}

async function seedAuthenticatedUser(page: Page) {
  await page.addInitScript(() => {
    const site = window.location.origin;
    const organization = { id: "org-1", name: "Demo Org" };
    const user = {
      accountId: site,
      siteName: "SFTP E2E",
      name: "SFTP Tester",
      site,
      org: organization,
      availableOrgs: [organization],
      system_roles: [],
      connectionInfo: { protocol: "", username: "" }
    };

    localStorage.setItem("koko:sftp-tour:v3", "completed");
    localStorage.setItem("luna:workspace-tour:v3", "completed");
    localStorage.setItem(
      "userInfoV2",
      JSON.stringify({
        currentAccountId: site,
        currentSite: site,
        loggedIn: true,
        currentUser: user,
        currentOrganizations: [organization],
        userMap: { [site]: user },
        currentRdpClientOption: {},
        currentConnectionInfoMap: {},
        currentConnectionPreferenceMap: {}
      })
    );
  });
}

async function installSftpBackend(page: Page): Promise<MockSftpServer> {
  const server: MockSftpServer = {
    commands: [],
    connectionTokenBodies: [],
    websocketUrls: []
  };
  const directories = new Map<string, SftpEntry[]>([
    ["/home/tester", cloneEntries(rootEntries)],
    ["/home/tester/docs", cloneEntries(docsEntries)]
  ]);
  const files = new Map<string, Buffer>([["/home/tester/release.txt", Buffer.from("release")]]);

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    let body: unknown;

    if (pathname === "/api/v1/authentication/web-session/status/") {
      body = {
        scope: "a".repeat(40),
        state_version: 1,
        locked: false,
        has_password: true,
        idle_lock_time: 0,
        user: { id: "user-1", name: "SFTP Tester", username: "tester" }
      };
    } else if (pathname.includes("/users/profile/permissions")) {
      body = {
        workbench_orgs: [{ id: "org-1", name: "Demo Org", is_root: false, is_default: true, is_system: false }]
      };
    } else if (pathname.includes("/users/profile") || pathname === "/api/v1/profile/") {
      body = {
        id: "user-1",
        name: "SFTP Tester",
        username: "tester",
        org_id: "org-1",
        org_name: "Demo Org"
      };
    } else if (pathname.includes("/settings/public")) {
      body = { SECURITY_COMMAND_EXECUTION: true };
    } else if (pathname.includes("/orgs/orgs/current")) {
      body = { id: "org-1", name: "Demo Org", comment: "" };
    } else if (pathname.includes("/perms/users/") && pathname.endsWith("/assets/asset-1/")) {
      body = {
        id: "asset-1",
        name: "SFTP Host",
        address: "10.0.0.10",
        permed_protocols: [{ name: "sftp" }],
        permed_accounts: [{ id: "account-1", name: "root", username: "root", alias: "root" }]
      };
    } else if (pathname.includes("/perms/users/") && pathname.endsWith("/assets/database-1/")) {
      body = {
        id: "database-1",
        name: "Database Host",
        address: "10.0.0.20",
        permed_protocols: [{ name: "oracle" }],
        permed_accounts: []
      };
    } else if (pathname.includes("/nodes/children-with-assets/")) {
      body = [
        {
          id: "asset-1",
          name: "SFTP Host",
          isParent: false,
          meta: {
            data: {
              id: "asset-1",
              name: "SFTP Host",
              address: "10.0.0.10",
              permedProtocols: [{ name: "sftp" }],
              permedAccounts: [{ id: "account-1", name: "root", username: "root", alias: "root" }]
            }
          }
        }
      ];
    } else if (pathname === "/api/v1/assets/favorite-folders/") {
      body = [];
    } else if (pathname === "/api/v1/assets/favorite-assets/") {
      body = [];
    } else if (pathname === "/api/v1/terminal/endpoints/smart/") {
      body = { value: page.url().split("/luna/")[0] };
    } else if (pathname === "/api/v1/terminal/components/connect-methods/") {
      body = {
        sftp: [
          {
            value: "web_sftp",
            label: "SFTP",
            type: "web",
            icon: "",
            disabled: false,
            listen: "",
            component: "koko"
          }
        ],
        originals: []
      };
    } else if (pathname === "/api/v1/authentication/connection-token/") {
      server.connectionTokenBodies.push((request.postDataJSON() || {}) as Record<string, unknown>);
      body = { id: "sftp-token", is_active: true };
    } else {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: pathname }) });
      return;
    }

    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.route("**/koko/api/connect-ticket/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ticket: "sftp-ticket" })
    })
  );

  await page.routeWebSocket("**/koko/ws/sftp/**", (socket: WebSocketRoute) => {
    server.websocketUrls.push(socket.url());

    socket.onMessage((raw) => {
      const message = (typeof raw === "string" ? JSON.parse(raw) : parseSftpBinaryFrame(raw)) as SftpRequest;
      if (!message) throw new Error("Invalid SFTP frame");
      if (message.type !== "SFTP_DATA") return;
      server.commands.push(message);
      const data = JSON.parse(message.data || "{}") as {
        path?: string;
        name?: string;
        new_name?: string;
        transfer_id?: string;
        sha256?: string;
        size?: number;
        offset?: number;
        length?: number;
      };
      if (message.cmd === "list") {
        const path = data.path || "/home/tester";
        if (path === "/missing") {
          socket.send(
            JSON.stringify({
              id: message.id,
              type: "SFTP_DATA",
              cmd: "list",
              data: "[]",
              err: "file does not exist",
              error_code: "sftp_path_not_found"
            })
          );
          return;
        }
        socket.send(
          JSON.stringify({
            id: message.id,
            type: "SFTP_DATA",
            cmd: "list",
            data: JSON.stringify(directories.get(path) || []),
            current_path: path
          })
        );
        return;
      }

      if (message.cmd === "mkdir" && data.path) {
        const entries = directories.get(parentPath(data.path)) || [];
        entries.push({
          name: baseName(data.path),
          size: "",
          perm: "drwxr-xr-x",
          mod_time: "2026-08-17T08:04:00Z",
          type: "directory",
          is_dir: true
        });
        directories.set(data.path, []);
      }

      if (message.cmd === "rm" && data.path) {
        const targetPath = data.path;
        const parent = parentPath(targetPath);
        directories.set(
          parent,
          (directories.get(parent) || []).filter((entry) => entry.name !== baseName(targetPath))
        );
        directories.delete(targetPath);
        files.delete(targetPath);
      }

      if (message.cmd === "rename" && data.path && data.new_name) {
        const parent = parentPath(data.path);
        const previousName = baseName(data.path);
        const entries = directories.get(parent) || [];
        const entry = entries.find((item) => item.name === previousName);
        if (entry) entry.name = data.new_name;
        const nextPath = `${parent === "/" ? "" : parent}/${data.new_name}`;
        const body = files.get(data.path);
        if (body) {
          files.delete(data.path);
          files.set(nextPath, body);
        }
      }

      if (message.cmd.startsWith("transfer_")) {
        if (message.cmd === "transfer_read") {
          const body = files.get(data.path || "") || Buffer.alloc(0);
          const offset = data.offset || 0;
          const slice = body.subarray(offset, offset + (data.length || body.length));
          socket.send(
            Buffer.from(
              encodeSftpBinaryFrame({
                id: message.id,
                type: "SFTP_BINARY",
                cmd: message.cmd,
                data: JSON.stringify({
                  offset,
                  sha256: createHash("sha256").update(slice).digest("hex"),
                  eof: offset + slice.length >= body.length
                }),
                raw: slice
              })
            )
          );
          return;
        }

        if (message.cmd === "transfer_write") {
          if (!message.raw || typeof raw === "string") throw new Error("Expected a binary upload chunk");
          expect(data.sha256).toBe(createHash("sha256").update(message.raw).digest("hex"));
          socket.send(
            JSON.stringify({
              id: message.id,
              type: "SFTP_DATA",
              cmd: message.cmd,
              data: JSON.stringify({ committed_bytes: (data.offset || 0) + message.raw.byteLength, duplicate: false })
            })
          );
          return;
        }

        if (message.cmd === "transfer_commit" && data.path) {
          const parent = parentPath(data.path);
          const name = baseName(data.path);
          const entries = directories.get(parent) || [];
          if (!entries.some((entry) => entry.name === name)) {
            entries.push({
              name,
              size: String(data.size || 0),
              perm: "-rw-r--r--",
              mod_time: "2026-08-17T08:05:00Z",
              type: "file",
              is_dir: false
            });
            directories.set(parent, entries);
          }
        }

        socket.send(
          JSON.stringify({
            id: message.id,
            type: "SFTP_DATA",
            cmd: message.cmd,
            data: JSON.stringify({
              transfer_id: data.transfer_id || "transfer",
              committed_bytes: message.cmd === "transfer_commit" ? data.size || 0 : 0,
              total_bytes: data.size || 0,
              state: message.cmd === "transfer_commit" ? "completed" : "ready"
            })
          })
        );
        return;
      }

      socket.send(JSON.stringify({ id: message.id, type: "SFTP_DATA", cmd: message.cmd, data: "ok" }));
    });

    const data = JSON.stringify({
      capabilities: {
        web_sftp: {
          schema_version: 1,
          file_editor: {
            enabled: true,
            read: true,
            write: true,
            save: { version: 1, expected_version: true, force: true, max_bytes: 10 * 1024 * 1024 }
          }
        }
      }
    });
    setTimeout(() => socket.send(JSON.stringify({ id: "connect-1", type: "CONNECT", data })), 50);
  });

  return server;
}

async function openSftpWorkbench(page: Page) {
  let lastError: unknown;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.goto("files?tool_window=1", { waitUntil: "domcontentloaded" });
      const workspace = page.locator('[data-sftp-tour="workspace"]');
      await workspace.waitFor({ state: "visible", timeout: 10_000 });
      return workspace;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(500);
    }
  }

  throw lastError;
}

async function selectToolbarAction(page: Page, label: string) {
  const action = page.getByRole("button", { name: label });
  if (await action.isVisible()) {
    await action.click();
    return;
  }
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: label }).click();
}

async function connectRemoteSftp(page: Page) {
  await openSftpWorkbench(page);
  await page.getByRole("button", { name: "Connect remote SFTP" }).click();
  const dialog = page.getByRole("dialog", { name: "Connect remote SFTP" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "SFTP Host" }).click();
  await page.getByRole("dialog", { name: "SFTP Host" }).getByRole("button", { name: "Connect" }).click();

  const table = page.locator('[data-sftp-tour="file-table"]');
  await expect(table.getByText("release.txt", { exact: true })).toBeVisible();
  return table;
}

test.describe("koko SFTP workbench", () => {
  test.beforeEach(async ({ page }) => {
    await seedAuthenticatedUser(page);
  });

  test("hides non-SFTP assets from recent connections", async ({ page }) => {
    await installSftpBackend(page);
    await openSftpWorkbench(page);
    await page.evaluate(() => {
      const site = window.location.origin;
      localStorage.setItem(
        `workspace-recent-connections:${encodeURIComponent(site)}:user-1`,
        JSON.stringify([
          {
            id: "asset-1",
            name: "Recent SFTP Host",
            address: "10.0.0.10",
            platform: "Linux",
            zone: "",
            isActive: true,
            category: "host",
            type: "linux"
          },
          {
            id: "database-1",
            name: "Database Host",
            address: "10.0.0.20",
            platform: "Oracle",
            zone: "",
            isActive: true,
            category: "database",
            type: "oracle"
          }
        ])
      );
    });
    await page.getByRole("button", { name: "Connect remote SFTP" }).click();

    const dialog = page.getByRole("dialog", { name: "Connect remote SFTP" });
    await expect(dialog.getByText("Recent SFTP Host")).toBeVisible();
    await expect(dialog.getByText("Database Host")).toHaveCount(0);
  });

  test("blocks browser uploads until a remote SFTP target is connected", async ({ page }) => {
    const server = await installSftpBackend(page);
    const workspace = await openSftpWorkbench(page);
    await expect(workspace.getByText("Local upload", { exact: true })).toBeVisible();
    await expect(workspace.getByRole("button", { name: "Connect remote SFTP" })).toBeVisible();

    const chooser = page.waitForEvent("filechooser");
    await workspace.getByRole("button", { name: "Choose files" }).click();
    await (
      await chooser
    ).setFiles({
      name: "release.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("release")
    });

    await expect(page.getByText("Connect a target SFTP server on the right first").first()).toBeVisible();
    expect(server.commands).toHaveLength(0);
  });

  test("connects through the SFTP API and navigates remote directories over WebSocket", async ({ page }) => {
    const server = await installSftpBackend(page);
    const table = await connectRemoteSftp(page);

    expect(server.connectionTokenBodies).toHaveLength(1);
    expect(server.connectionTokenBodies[0]).toMatchObject({
      asset: "asset-1",
      protocol: "sftp",
      account: "account-1",
      connect_method: "web_sftp"
    });
    expect(server.websocketUrls).toHaveLength(1);
    expect(server.websocketUrls[0]).toContain("/koko/ws/sftp/?token=sftp-token&ticket=sftp-ticket");

    await expect(table.getByText(".env", { exact: true })).toHaveCount(0);

    await table.getByRole("button", { name: "docs" }).dblclick();
    await expect(page.getByRole("navigation", { name: "/home/tester/docs" })).toBeVisible();
    await expect(table.getByText("guide.md", { exact: true })).toBeVisible();

    await selectToolbarAction(page, "Back");
    await expect(page.getByRole("navigation", { name: "/home/tester" })).toBeVisible();
    await expect(table.getByText("release.txt", { exact: true })).toBeVisible();

    const listedPaths = server.commands
      .filter((message) => message.cmd === "list")
      .map((message) => (JSON.parse(message.data || "{}") as { path?: string }).path);
    expect(listedPaths).toEqual(["", "/home/tester/docs", "/home/tester"]);
  });

  test("keeps the SFTP session open when a path does not exist", async ({ page }) => {
    const server = await installSftpBackend(page);
    const table = await connectRemoteSftp(page);

    await page.getByRole("navigation", { name: "/home/tester" }).dblclick();
    const pathInput = page.getByRole("textbox", { name: "Edit path" });
    await pathInput.fill("/missing");
    await pathInput.press("Enter");

    await expect(page.getByText("Path does not exist", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(0);
    await expect(table.getByText("release.txt", { exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "/home/tester" })).toBeVisible();
    expect(server.websocketUrls).toHaveLength(1);
  });

  test("creates and deletes entries through the SFTP mutation workflow", async ({ page }) => {
    const server = await installSftpBackend(page);
    const table = await connectRemoteSftp(page);

    await selectToolbarAction(page, "New folder");
    const createDialog = page.getByRole("dialog", { name: "New folder" });
    await createDialog.getByRole("textbox", { name: "New folder" }).fill("artifacts");
    await createDialog.getByRole("button", { name: "Confirm" }).click();
    await expect(table.getByText("artifacts", { exact: true })).toBeVisible();

    await page.getByRole("checkbox", { name: "Select file release.txt" }).check();
    await page.getByRole("toolbar", { name: "1 selected" }).getByRole("button", { name: "Delete" }).click();
    const deleteDialog = page.getByRole("dialog", { name: "Delete" });
    await expect(deleteDialog.getByText("Delete release.txt?")).toBeVisible();
    await deleteDialog.getByRole("button", { name: "Delete" }).click();
    await expect(table.getByText("release.txt", { exact: true })).toHaveCount(0);

    const mutations = server.commands
      .filter((message) => message.cmd === "mkdir" || message.cmd === "rm")
      .map((message) => ({
        command: message.cmd,
        data: JSON.parse(message.data || "{}")
      }));
    expect(mutations).toEqual([
      { command: "mkdir", data: { path: "/home/tester/artifacts" } },
      { command: "rm", data: { path: "/home/tester/release.txt" } }
    ]);
  });

  test("shows the transfer center trigger without a task", async ({ page }) => {
    await installSftpBackend(page);
    await openSftpWorkbench(page);

    await expect(page.getByRole("button", { name: "Transfer center" })).toBeVisible();
  });

  test("uploads from the remote toolbar through the transfer center", async ({ page }) => {
    const server = await installSftpBackend(page);
    const table = await connectRemoteSftp(page);

    await page.locator('.sftp-file-management__toolbar input[type="file"]').setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("notes")
    });

    await expect(page.locator("#sftp-transfer-center").getByText("notes.txt", { exact: true })).toBeVisible();
    await expect(table.getByText("notes.txt", { exact: true })).toBeVisible();
    const chunk = server.commands.find((message) => message.cmd === "transfer_write");
    expect(chunk?.raw).toEqual(Buffer.from("notes"));
    expect(server.commands.some((message) => message.cmd === "transfer_commit")).toBe(true);
  });

  test("downloads a remote file through the transfer center", async ({ page }) => {
    await page.addInitScript(() => Reflect.deleteProperty(window, "showSaveFilePicker"));
    await installSftpBackend(page);
    await connectRemoteSftp(page);

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("checkbox", { name: "Select file release.txt" }).check();
    await page.getByRole("toolbar", { name: "1 selected" }).getByRole("button", { name: "Download" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("release.txt");
    expect(await readFile(await download.path(), "utf8")).toBe("release");
    await expect(page.getByRole("button", { name: /Transfer center/ })).toBeVisible();
  });

  test("renames a remote file through the context menu", async ({ page }) => {
    const server = await installSftpBackend(page);
    const table = await connectRemoteSftp(page);

    await table.getByRole("button", { name: "release.txt" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog", { name: "Rename" });
    await dialog.getByRole("textbox", { name: "Rename" }).fill("release.md");
    await dialog.getByRole("button", { name: "Rename" }).click();

    await expect(table.getByText("release.md", { exact: true })).toBeVisible();
    await expect(table.getByText("release.txt", { exact: true })).toHaveCount(0);
    expect(
      server.commands.filter((message) => message.cmd === "rename").map((message) => JSON.parse(message.data || "{}"))
    ).toEqual([{ path: "/home/tester/release.txt", new_name: "release.md" }]);
  });

  test("shows hidden files when the preference is enabled", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("jumpserver-client:sftp-show-hidden-files", "true");
    });
    await installSftpBackend(page);
    const table = await connectRemoteSftp(page);
    await expect(table.getByText(".env", { exact: true })).toBeVisible();
  });
});
