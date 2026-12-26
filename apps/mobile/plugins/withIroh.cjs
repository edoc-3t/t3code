// Build the same transport as the desktop sidecar before autolinking the native module.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

const root = path.resolve(__dirname, "../../..");
const moduleDir = path.join(__dirname, "../modules/t3-iroh");
const targetDir = path.resolve(root, process.env.CARGO_TARGET_DIR || "native/iroh/target");
function run(command, args, env = {}) {
  execFileSync(command, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
}
function build(target, env) {
  run(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "--lib",
      "--manifest-path",
      "native/iroh/Cargo.toml",
      "--target",
      target,
    ],
    env,
  );
  return path.join(targetDir, target, "release");
}

function android() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const ndk =
    process.env.ANDROID_NDK_HOME ||
    process.env.ANDROID_NDK_ROOT ||
    (sdk && path.join(sdk, "ndk", "27.1.12297006"));
  if (!ndk) throw new Error("Set ANDROID_NDK_HOME to build EDoc 3T for Android.");
  const platform = require("node:os").platform();
  const host = { linux: "linux", darwin: "darwin", win32: "windows" }[platform];
  const bin = path.join(ndk, "toolchains/llvm/prebuilt", host + "-x86_64", "bin");
  const win = platform === "win32";
  for (const [abi, arch] of [
    ["arm64-v8a", "aarch64"],
    ["x86_64", "x86_64"],
  ]) {
    const target = arch + "-linux-android";
    const key = target.replaceAll("-", "_");
    const compiler = path.join(bin, target + "24-clang" + (win ? ".cmd" : ""));
    const dir = build(target, {
      ["CC_" + key]: compiler,
      ["AR_" + key]: path.join(bin, win ? "llvm-ar.exe" : "llvm-ar"),
      ["CARGO_TARGET_" + key.toUpperCase() + "_LINKER"]: compiler,
      ["CARGO_TARGET_" + key.toUpperCase() + "_RUSTFLAGS"]:
        "-C link-arg=-Wl,-z,max-page-size=16384",
    });
    const dest = path.join(moduleDir, "android/src/main/jniLibs", abi);
    fs.mkdirSync(dest, { recursive: true });
    fs.copyFileSync(path.join(dir, "libedoc_iroh.so"), path.join(dest, "libedoc_iroh.so"));
  }
}

function ios() {
  const lib = (target) => path.join(build(target), "libedoc_iroh.a");
  const device = lib("aarch64-apple-ios");
  const simulator = path.join(targetDir, "sim", "libedoc_iroh.a");
  fs.mkdirSync(path.dirname(simulator), { recursive: true });
  run("lipo", [
    "-create",
    lib("aarch64-apple-ios-sim"),
    lib("x86_64-apple-ios"),
    "-output",
    simulator,
  ]);
  const output = path.join(moduleDir, "ios/EdocIroh.xcframework");
  fs.rmSync(output, { recursive: true, force: true });
  run("xcodebuild", [
    "-create-xcframework",
    "-library",
    device,
    "-library",
    simulator,
    "-output",
    output,
  ]);
}

module.exports = (config) => {
  if (process.env.EDOC3T_SKIP_IROH === "1") return config;
  for (const [platform, compile] of [
    ["android", android],
    ["ios", ios],
  ]) {
    config = withDangerousMod(config, [
      platform,
      async (mod) => {
        compile();
        return mod;
      },
    ]);
  }
  return config;
};
