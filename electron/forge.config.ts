import type { ForgeConfig } from "@electron-forge/shared-types";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerDMG } from "@electron-forge/maker-dmg";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { MakerWix } from "@electron-forge/maker-wix";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { buildSshHelper } from "../scripts/build-ssh-helper.mjs";
import { createWindowsSigner } from "../scripts/windows-sign";
import { CLIENT_PROTOCOL } from "./src/shared/client-protocol";
import { MakerNsis } from "./maker-nsis";

const electronRoot = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(electronRoot, "..");
const iconsRoot = path.join(electronRoot, "assets", "icons");
const stagedResources = path.join(repositoryRoot, ".electron-resources");
const executableName = "JumpServer";
const helperEntitlements = path.join(electronRoot, "assets", "entitlements", "ssh-helper.plist");
const appleId = process.env.APPLE_ID || "";
const appleIdPassword = process.env.APPLE_ID_PASSWORD || "";
const appleTeamId = process.env.APPLE_TEAM_ID || "";
const macSigningIdentity = process.env.CSC_NAME || "";
const macSigningAvailable = process.platform === "darwin" && Boolean(macSigningIdentity);
const macNotarizationAvailable = macSigningAvailable && Boolean(appleId && appleIdPassword && appleTeamId);
const windowsSigner = createWindowsSigner();

function commandOutput(command: string, args: string[]) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout, stderr });
    });
  });
}

async function verifyMacPackageSignatures(outputPaths: string[]) {
  if (!macSigningAvailable) return;
  for (const outputPath of outputPaths) {
    const appEntry = (await readdir(outputPath, { withFileTypes: true })).find(
      (entry) => entry.isDirectory() && entry.name.endsWith(".app")
    );
    if (!appEntry) throw new Error(`packaged macOS application not found in ${outputPath}`);
    const appPath = path.join(outputPath, appEntry.name);
    const helpers = ["bin/jms-ssh"];
    if (process.env.JMS_PRIVATE_ACCESS_BUNDLE) helpers.push("private-access/private-access-helper");
    for (const helper of helpers) {
      const helperPath = path.join(appPath, "Contents", "Resources", helper);
      await commandOutput("codesign", ["--verify", "--strict", "--verbose=2", helperPath]);
      const details = await commandOutput("codesign", ["--display", "--verbose=2", helperPath]);
      if (details.stderr.includes("Signature=adhoc") || !details.stderr.includes("Authority=")) {
        throw new Error(`packaged ${helper} is not signed with an Apple signing identity`);
      }
      if (appleTeamId && !details.stderr.includes(`TeamIdentifier=${appleTeamId}`)) {
        throw new Error(`packaged ${helper} was signed by an unexpected Apple team`);
      }
      if (helper.startsWith("private-access/") && !/flags=.*\bruntime\b/.test(details.stderr)) {
        throw new Error("private access helper requires hardened runtime");
      }
    }
    await commandOutput("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath]);
  }
}

async function signWindowsPackage(directory: string) {
  await windowsSigner.signFile(path.join(directory, `${executableName}.exe`));
  await windowsSigner.signFile(path.join(directory, "resources", "bin", "jms-ssh.exe"));
  const faceWorker = path.join(directory, "resources", "face-engine", "facelive-worker.exe");
  if (existsSync(faceWorker)) await windowsSigner.signFile(faceWorker);
}

async function copyRuntimeNativeModules(buildPath: string) {
  const destinationRoot = path.join(buildPath, "node_modules");
  const copied = new Set<string>();

  async function copyPackage(name: string) {
    if (copied.has(name) || name === "cpu-features") return;
    copied.add(name);
    const source = path.join(repositoryRoot, "node_modules", name);
    if (!existsSync(source)) throw new Error(`missing runtime dependency ${name}`);
    await cp(source, path.join(destinationRoot, name), { recursive: true, dereference: true });
    let manifest: { dependencies?: Record<string, string> };
    try {
      manifest = JSON.parse(await readFile(path.join(source, "package.json"), "utf8"));
    } catch (cause) {
      throw new Error(`unable to read package metadata for ${name}`, { cause });
    }
    for (const dependency of Object.keys(manifest.dependencies || {})) {
      await copyPackage(dependency);
    }
  }

  await mkdir(destinationRoot, { recursive: true });
  await copyPackage("node-pty");
}

const config: ForgeConfig = {
  outDir: path.join(repositoryRoot, "release", "electron"),
  packagerConfig: {
    appBundleId: "com.jumpserver.client",
    appCategoryType: "public.app-category.developer-tools",
    executableName,
    asar: {
      unpack: "**/node_modules/node-pty/**"
    },
    extendInfo: {
      NSCameraUsageDescription: "JumpServer uses the camera for local face verification and presence monitoring."
    },
    icon: path.join(iconsRoot, process.platform === "win32" ? "icon.ico" : "icon.icns"),
    extraResource: [
      ...["dist", "plugins", "icons", "face-engine"]
        .map((name) => path.join(stagedResources, name))
        .filter((candidate) => existsSync(candidate)),
      ...(process.platform === "darwin" && process.env.JMS_PRIVATE_ACCESS_BUNDLE
        ? [path.join(stagedResources, "private-access")]
        : []),
      path.join(stagedResources, "bin")
    ],
    ignore: (file) => {
      if (!file) return false;
      return !(file === "/package.json" || file.startsWith("/.vite"));
    },
    protocols: [
      {
        name: "JumpServer URL",
        schemes: [CLIENT_PROTOCOL]
      }
    ],
    osxSign: macSigningAvailable
      ? {
          identity: macSigningIdentity,
          optionsForFile: (filePath) =>
            filePath.endsWith(path.join("Resources", "bin", "jms-ssh")) ||
            filePath.endsWith(path.join("Resources", "private-access", "private-access-helper"))
              ? { entitlements: helperEntitlements, hardenedRuntime: true }
              : {}
        }
      : undefined,
    osxNotarize: macNotarizationAvailable
      ? {
          appleId,
          appleIdPassword,
          teamId: appleTeamId
        }
      : undefined
  },
  rebuildConfig: {},
  hooks: {
    async generateAssets(_config, platform, arch) {
      await buildSshHelper({ platform, architecture: arch });
    },
    async packageAfterCopy(_config, buildPath) {
      await copyRuntimeNativeModules(buildPath);
    },
    async postPackage(_config, { platform, outputPaths }) {
      if (platform === "darwin") await verifyMacPackageSignatures(outputPaths);
      if (platform === "win32" && windowsSigner.enabled) {
        for (const outputPath of outputPaths) await signWindowsPackage(outputPath);
      }
    },
    async postMake(_config, results) {
      for (const result of results) {
        const { packageJSON, platform, arch } = result;
        const productName = (packageJSON.productName || packageJSON.name).replace(/\s+/g, "-");
        const archSuffix = platform === "win32" && arch === "x64" ? "" : `-${arch}`;
        for (let index = 0; index < result.artifacts.length; index++) {
          const artifact = result.artifacts[index];
          const extension = path.extname(artifact);
          if (![".dmg", ".exe", ".msi", ".deb", ".rpm"].includes(extension)) continue;
          const installerSuffix = extension === ".exe" ? "-Setup" : "";
          const destination = path.join(
            path.dirname(artifact),
            `${productName}-${packageJSON.version}${archSuffix}${installerSuffix}${extension}`
          );
          if (artifact !== destination) await rename(artifact, destination);
          result.artifacts[index] = destination;
          if (platform === "win32" && extension === ".msi") await windowsSigner.signFile(destination);
        }
      }
      return results;
    }
  },
  makers: [
    new MakerDMG({
      icon: path.join(iconsRoot, "icon.icns"),
      background: path.join(electronRoot, "assets", "dmg", "background.png"),
      iconSize: 80,
      contents: (opts) => [
        { x: 130, y: 220, type: "file", path: opts.appPath },
        { x: 410, y: 220, type: "link", path: "/Applications" }
      ],
      additionalDMGOptions: {
        window: { size: { width: 540, height: 380 } }
      }
    }),
    new MakerNsis({
      projectDir: electronRoot,
      options: {
        appId: "com.jumpserver.client",
        protocols: [{ name: "JumpServer URL", schemes: [CLIENT_PROTOCOL] }],
        win: {
          executableName,
          icon: path.join(iconsRoot, "icon.ico"),
          signExecutable: windowsSigner.enabled,
          signtoolOptions: windowsSigner.enabled
            ? {
                signingHashAlgorithms: ["sha256"],
                sign: async ({ path: file }, packager) => {
                  // NSIS also requests signing of the third-party resources/elevate.exe.
                  const outputDirectory = packager?.config.directories?.output;
                  if (outputDirectory && path.relative(outputDirectory, path.dirname(file)) === "") {
                    await windowsSigner.signFile(file);
                  }
                }
              }
            : undefined
        },
        nsis: {
          oneClick: false,
          selectPerMachineByDefault: true,
          include: path.join(electronRoot, "assets", "installer.nsh"),
          allowToChangeInstallationDirectory: true,
          createDesktopShortcut: true,
          createStartMenuShortcut: true,
          runAfterFinish: true,
          deleteAppDataOnUninstall: false,
          differentialPackage: false
        }
      }
    }),
    new MakerWix({
      defaultInstallMode: "perMachine",
      exe: `${executableName}.exe`,
      icon: path.join(iconsRoot, "icon.ico"),
      programFilesFolderName: "Client",
      nestedFolderName: "JumpServer",
      language: 1033,
      manufacturer: "JumpServer",
      ui: { chooseDirectory: true }
    }),
    new MakerDeb({
      options: {
        bin: executableName,
        categories: ["Development"],
        mimeType: [`x-scheme-handler/${CLIENT_PROTOCOL}`],
        icon: path.join(iconsRoot, "icon.png")
      }
    }),
    new MakerRpm({
      options: {
        bin: executableName,
        categories: ["Development"],
        mimeType: [`x-scheme-handler/${CLIENT_PROTOCOL}`],
        icon: path.join(iconsRoot, "icon.png")
      }
    })
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      build: [
        {
          entry: path.join(electronRoot, "src", "bootstrap.ts"),
          config: path.join(electronRoot, "vite.main.config.ts"),
          target: "main"
        },
        {
          entry: path.join(electronRoot, "src", "preload.ts"),
          config: path.join(electronRoot, "vite.preload.config.ts"),
          target: "preload"
        },
        {
          entry: path.join(electronRoot, "src", "replay", "replay-renderer-preload.ts"),
          config: path.join(electronRoot, "vite.preload.config.ts"),
          target: "preload"
        },
        {
          entry: path.join(electronRoot, "src", "replay", "web-recording-preload.ts"),
          config: path.join(electronRoot, "vite.preload.config.ts"),
          target: "preload"
        }
      ],
      renderer: []
    })
  ]
};

export default config;
