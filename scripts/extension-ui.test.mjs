import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";

const entrypoint = readFileSync(new URL("../src/extension.ts", import.meta.url), "utf8");
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("activation does not create filename-specific status UI", () => {
    assert.doesNotMatch(entrypoint, /createTestFileStatus|createStatusBarItem|testFileStatus/);
    assert.equal(existsSync(new URL("../src/testFileStatus.ts", import.meta.url)), false);
});

test("Ond files format on save by default", () => {
    const defaults = manifest.contributes.configurationDefaults;
    const ond = defaults?.["[ond]"];
    assert.equal(ond?.["editor.formatOnSave"], true);
    assert.equal(ond?.["editor.defaultFormatter"], `${manifest.publisher}.${manifest.name}`);
    assert.equal(Object.hasOwn(defaults, "editor.formatOnSave"), false);
    assert.equal(Object.hasOwn(defaults, "editor.defaultFormatter"), false);
});
