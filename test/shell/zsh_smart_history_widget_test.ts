import { assertEquals, describe, it, path } from "../deps.ts";
import {
  hasZsh,
  parseNullSeparatedPairs,
  shellQuote,
  ZSH_WIDGETS_DIR,
} from "./zsh_test_utils.ts";

const WIDGET = "zeno-smart-history-selection";

const createClientStub = async (root: string, log: string): Promise<void> => {
  const file = path.join(root, "bin", "zeno-history-client");
  await Deno.mkdir(path.dirname(file), { recursive: true });
  await Deno.writeTextFile(
    file,
    `#!/bin/sh\nprintf '%s\\n' ${shellQuote(root)} >>${shellQuote(log)}\n`,
  );
  await Deno.chmod(file, 0o755);
};

const runWidget = async (
  { hasScripts, zenoRoot }: { hasScripts: boolean; zenoRoot?: string },
) => {
  const tempDir = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "zeno-zsh-smart-history-" }),
  );

  try {
    const root = path.join(tempDir, "root");
    const cwd = path.join(tempDir, "cwd");
    const log = path.join(tempDir, "log");
    const widgetsDir = path.join(root, "shells", "zsh", "widgets");
    await Deno.mkdir(widgetsDir, { recursive: true });
    await Deno.copyFile(
      path.join(ZSH_WIDGETS_DIR, WIDGET),
      path.join(widgetsDir, WIDGET),
    );
    await Deno.writeTextFile(log, "");
    await createClientStub(cwd, log);
    await createClientStub(root, log);
    if (hasScripts) {
      const script = "zeno-smart-history-scope.sh";
      const scriptsDir = path.join(root, "shells", "zsh", "scripts");
      await Deno.mkdir(scriptsDir);
      await Deno.copyFile(
        path.join(ZSH_WIDGETS_DIR, "..", "scripts", script),
        path.join(scriptsDir, script),
      );
    }
    if (zenoRoot) {
      await createClientStub(path.join(tempDir, zenoRoot), log);
    }

    const result = await new Deno.Command("zsh", {
      args: [
        "-dfc",
        [
          zenoRoot
            ? `export ZENO_ROOT=${shellQuote(path.join(tempDir, zenoRoot))}`
            : "unset ZENO_ROOT",
          "export ZENO_DISABLE_SOCK=1 ZENO_FZF_COMMAND=true",
          'function zle() { LAST_ZLE_CALL="$1" }',
          `fpath=(${shellQuote(widgetsDir)} $fpath)`,
          `autoload -Uz ${WIDGET}`,
          WIDGET,
          "result=$?",
          "print -rn -- STATUS$'\\0'$result$'\\0'",
          "print -rn -- ZLE$'\\0'$LAST_ZLE_CALL$'\\0'",
          "print -rn -- ROOT$'\\0'${ZENO_ROOT-}$'\\0'",
          "print -rn -- CWD_IN_PATH$'\\0'${path[(I)$PWD/bin]}$'\\0'",
        ].join("\n"),
      ],
      cwd,
      // The widget needs a UTF-8 locale for its non-ASCII delimiter.
      env: { LC_ALL: Deno.build.os === "darwin" ? "en_US.UTF-8" : "C.UTF-8" },
      stdin: "null",
    }).output();

    const relative = (value: string) => value.replaceAll(`${tempDir}/`, "");
    const parsed = parseNullSeparatedPairs(result.stdout, ["CWD_IN_PATH"]);
    return {
      status: parsed.STATUS,
      zle: parsed.ZLE,
      root: relative(parsed.ROOT),
      cwdInPath: parsed.CWD_IN_PATH !== "0",
      clients: relative(await Deno.readTextFile(log)),
    };
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
};

describe("zeno-smart-history-selection root", () => {
  it("is found from the widget file without ZENO_ROOT", async () => {
    if (!await hasZsh()) {
      return;
    }

    assertEquals(await runWidget({ hasScripts: true }), {
      status: "0",
      zle: "reset-prompt",
      root: "root",
      cwdInPath: false,
      clients: "root\n",
    });
  });

  it("is an error when the widget file is not in a zeno directory", async () => {
    if (!await hasZsh()) {
      return;
    }

    assertEquals(await runWidget({ hasScripts: false }), {
      status: "1",
      zle: "-M",
      root: "",
      cwdInPath: false,
      clients: "",
    });
  });

  it("is ZENO_ROOT when it is set", async () => {
    if (!await hasZsh()) {
      return;
    }

    assertEquals(await runWidget({ hasScripts: true, zenoRoot: "custom" }), {
      status: "0",
      zle: "reset-prompt",
      root: "custom",
      cwdInPath: false,
      clients: "custom\n",
    });
  });
});
