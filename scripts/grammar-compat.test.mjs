import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const grammar = JSON.parse(readFileSync(new URL("../syntaxes/ond.tmLanguage.json", import.meta.url), "utf8"));

// Exercise ordered rules and begin/end state across lines without adding a test dependency.
// The grammar's regex subset is shared by JavaScript and Oniguruma; native TextMate QA
// separately checks the editor engine. This runner intentionally covers no other syntax.
function tokenize(source, root = grammar, states) {
    const frames = [{ rule: root }];
    function* expand(patterns) {
        for (const rule of patterns ?? []) {
            if (rule.include) {
                const target = rule.include === "$self" ? grammar : grammar.repository[rule.include.slice(1)];
                if (target.match || target.begin) yield target;
                else yield* expand(target.patterns);
            } else yield rule;
        }
    }
    const scopes = () => frames.flatMap(frame => frame.rule.name ? [frame.rule.name] : []);
    return source.map(line => {
        const result = Array.from({ length: line.length }, () => []);
        let offset = 0;
        let steps = 0;
        const paint = (start, end, names) => {
            for (let column = start; column < end; column++) result[column] = [...names];
        };
        while (offset <= line.length) {
            assert(++steps < 2000, "grammar must make progress");
            const current = frames.at(-1).rule;
            const candidates = [];
            const end = { regex: current.end, rule: current, kind: "end" };
            if (current.end && !current.applyEndPatternLast) candidates.push(end);
            for (const rule of expand(current.patterns)) {
                candidates.push({ regex: rule.match ?? rule.begin, rule, kind: rule.match ? "match" : "begin" });
            }
            if (current.end && current.applyEndPatternLast) candidates.push(end);
            let next;
            for (const candidate of candidates) {
                const regex = new RegExp(candidate.regex, candidate.regex.includes("\\p{") ? "dgu" : "dg");
                regex.lastIndex = offset;
                const match = regex.exec(line);
                if (match && (!next || match.index < next.match.index)) next = { ...candidate, match };
            }
            if (!next) {
                paint(offset, line.length, scopes());
                break;
            }
            const { rule, match, kind } = next;
            paint(offset, match.index, scopes());
            if (kind === "begin") frames.push({ rule });
            const tokenScopes = [...scopes(), ...(kind === "match" && rule.name ? [rule.name] : [])];
            paint(match.index, match.index + match[0].length, tokenScopes);
            const captures = rule[kind === "begin" ? "beginCaptures" : kind === "end" ? "endCaptures" : "captures"];
            for (const [group, capture] of Object.entries(captures ?? {})) {
                const span = match.indices[Number(group)];
                if (span && capture.name) for (let column = span[0]; column < span[1]; column++) result[column].push(capture.name);
                if (span && capture.patterns) {
                    const captured = tokenize([line.slice(span[0], span[1])], capture)[0];
                    for (let column = span[0]; column < span[1]; column++) result[column].push(...captured[column - span[0]]);
                }
            }
            if (kind === "end") frames.pop();
            assert(match[0].length || kind !== "match", "empty match rules must make progress");
            offset = match.index + match[0].length;
        }
        states?.push(frames.length);
        return result;
    });
}

function check(source, expectations) {
    const lines = Array.isArray(source) ? source : [source];
    const tokens = tokenize(lines);
    for (const [row, word, scope, occurrence = 0] of expectations) {
        let column = -1;
        for (let index = 0; index <= occurrence; index++) column = lines[row].indexOf(word, column + 1);
        assert(column >= 0, `missing fixture token ${word}`);
        const actual = tokens[row][column];
        if (scope?.startsWith("!")) assert(!actual.includes(scope.slice(1)), `${word} leaked ${scope.slice(1)}: ${actual}`);
        else if (scope) assert(actual.includes(scope), `${word} in ${lines[row]}: expected ${scope}, got ${actual}`);
        else assert(!actual.some(name => /^(?:meta\.(?:asm|role)|variable\.other\.readwrite|keyword\.other)/.test(name)), `${word} leaked context: ${actual}`);
    }
}

const call = "entity.name.function.call.ond";
const keyword = "keyword.other.ond";
const register = "variable.other.readwrite.ond";
const type = "entity.name.type.ond";
const label = "entity.name.function.declaration.ond";

test("keeps declarations and recognizes Ond 0.7 builtins", () => {
    for (const word of ["const", "func", "interface", "struct", "type", "var"]) check(word, [[0, word, "storage.type.declaration.ond"]]);
    check("load32(0); store32(0, 1); here(); thisFile(); sizeof(u32)", [
        [0, "load32", call], [0, "store32", call],
        [0, "here", "support.function.builtin.ond"], [0, "thisFile", call], [0, "sizeof", call],
    ]);
    check("for key, value in items { scores := make(map[u32]string, 4); delete(scores, key) }", [
        [0, "in", "keyword.control.ond"], [0, "make", "support.function.builtin.ond"],
        [0, "map", "support.type.builtin.ond"], [0, "string", "support.type.builtin.ond"],
        [0, "delete", "support.function.builtin.ond"],
    ]);
    check("func f() -> (name: string, bool) {}", [[0, "->", "punctuation.separator.return-type.ond"], [0, "name", "variable.other.readwrite.ond"]]);
});

test("highlights the extended builtin numeric types", () => {
    const added = ["i64", "u64", "f64", "q16", "q32"];
    check(`var a: i64; var b: u64; var c: f64; var d: q16; var e: q32; func f(x: i64) -> q32 {}`, [
        ...added.map(word => [0, word, "support.type.builtin.ond"]),
        [0, "i64", "support.type.builtin.ond", 1],
        [0, "q32", "support.type.builtin.ond", 1],
    ]);
    for (const word of added) {
        check(`// ${word}`, [[0, word, "!support.type.builtin.ond"]]);
        check(`/* ${word} */`, [[0, word, "!support.type.builtin.ond"]]);
        check(`var text: string = "${word}";`, [[0, word, "!support.type.builtin.ond"]]);
        check(`var text: string = \`${word}\`;`, [[0, word, "!support.type.builtin.ond"]]);
    }
    check("var i64Value: u32; var my_q32: u32", [
        [0, "i64", "!support.type.builtin.ond"],
        [0, "q32", "!support.type.builtin.ond"],
    ]);
});

test("highlights complete integer literals in Ond expressions", () => {
    const valid = ["0xFF", "0Xff", "0b1010", "0B1010", "0o755", "0O755", "0x_FF", "0b_101", "0o_17", "0755", "0_600", "1_000", "0", "42"];
    const source = `func values() { var value: u32 = ${valid.join(" + ")}; }`;
    const tokens = tokenize([source])[0];
    let cursor = source.indexOf("= ") + 2;
    for (const literal of valid) {
        const column = source.indexOf(literal, cursor);
        assert(column >= 0, `missing fixture literal ${literal}`);
        for (let offset = 0; offset < literal.length; offset++) {
            assert(tokens[column + offset].includes("constant.numeric.integer.ond"), `${literal} was not fully highlighted`);
        }
        cursor = column + literal.length;
    }
    check("var 日本0xFF: u32 = 0xFF; var text: string = \"0o755\"", [
        [0, "0xFF", "!constant.numeric.integer.ond"],
        [0, "0xFF", "constant.numeric.integer.ond", 1],
        [0, "0o755", "!constant.numeric.integer.ond"],
    ]);
    for (const invalid of ["0x", "0b_", "0o__7", "1_", "1__0"]) {
        const result = tokenize([`var value: u32 = ${invalid};`])[0];
        const column = `var value: u32 = ${invalid};`.indexOf(invalid);
        assert(!result.slice(column, column + invalid.length).every(scopes => scopes.includes("constant.numeric.integer.ond")), `${invalid} was fully highlighted`);
    }
    check("var ratio: f32 = 1.25", [[0, "1.25", "constant.numeric.float.ond"]]);
});

test("preserves builtin and control precedence in root, role, and nested blocks", () => {
    for (const prefix of ["", "role Debug { ", "role Debug { if true { "]) {
        check(`${prefix}here(); delete(items, key); if (true) {}`, [
            [0, "here", "support.function.builtin.ond"],
            [0, "delete", "support.function.builtin.ond"],
            [0, "if (", "keyword.control.ond"],
        ]);
    }
});

test("keeps ordinary asm and role calls and function declarations", () => {
    for (const source of ["_ = asm() + 1", "_ = asm[u32](1)", "asm()", "asm /* call */ () + 1"]) {
        // Existing generic calls accept spaces; comment-separated calls stay ordinary identifiers.
        check(source, [[0, "asm", source.includes("/*") ? null : call]]);
    }
    check("func asm() {}", [[0, "asm", label]]);
    check("func role() {}", [[0, "role", label]]);
    check("role()", [[0, "role", call]]);
    for (const source of ["role /* call */()", "role /* call */(value)"]) check(source, [[0, "role", null]]);
    check("var role: u32 = 1; var noreturn: u32 = 2; var r1: u32 = 3", [[0, "role", null], [0, "noreturn", null], [0, "r1", null]]);
    check("value.method[u32](1)", [[0, "method", "entity.name.function.method.ond"]]);
});

test("progresses through commented and multiline asm headers to the body", () => {
    for (const source of [
        ["asm (r1 <- value) /* input */ { ADD r2,r1,r0,0 }"],
        ["asm /* inputs */ (r1 <- value) { ADD r2,r1,r0,0 }"],
        ["asm (r1 <- value)", "/* input */", "{ ADD r2,r1,r0,0 }"],
        ["asm /* inputs", " */ (r1 <- value) { ADD r2,r1,r0,0 }"],
        ["asm(", " r1 <- compute(grouped(value, nested(2))),", " r2 -> output,", ") // inputs", "{ ADD r2,r1,r0,0 }"],
        ["asm noreturn /* inputs */ (r1 <- target) { ADD r2,r1,r0,0 }"],
        ["asm () /* empty */ { ADD r2,r1,r0,0 }"],
    ]) {
        // A line ending in asm( is also an ordinary call prefix. TextMate cannot
        // recolor that earlier line when a later binding or body resolves the header.
        check(source, [[0, "asm", source[0] === "asm(" ? call : keyword], [source.length - 1, "ADD", keyword], [source.length - 1, "r2", register]]);
    }
});

test("progresses through role headers and restores scope after nested bodies", () => {
    check(["role Debug,", " Release {", " if true { role 日本語 { asm { ADD r1,r0,r0,1 } } }", "}", "var ADD: u32 = 1"], [
        [0, "role", keyword], [0, "Debug", type], [1, "Release", type],
        [2, "role", keyword], [2, "日本語", type], [2, "ADD", keyword], [4, "ADD", null],
    ]);
    check("role /* choose */ Debug { func value() {} }", [[0, "role", keyword], [0, "Debug", type], [0, "value", label]]);
    check(["role /* choose", " */ 日本語 {", "}", "role()"], [[0, "role", keyword], [1, "日本語", type], [3, "role", call]]);
});

test("gives asm labels priority over register and mnemonic spellings", () => {
    check("asm { r1: ADD: ADD r2,r0,r0,0 }", [[0, "r1", label], [0, "ADD", label], [0, "ADD", keyword, 1], [0, "r2", register]]);
});

test("limits registers and binding directions to their asm contexts", () => {
    check(["asm(", " r1 <- choose((r1 + 1), a<-b),", " r2 -> output,", " r3 <-> value,", ") {", " ADD r2,r1,r0,0x_FF", "}", "var ADD: u32 = r1"], [
        [1, "r1", register], [1, "r1", "!variable.other.readwrite.ond", 1], [1, "choose", call], [1, "<-", "keyword.operator.ond"],
        [2, "r2", register], [3, "r3", register], [3, "<->", "keyword.operator.ond"],
        [5, "ADD", keyword], [5, "0x_FF", "constant.numeric.integer.ond"], [7, "ADD", null], [7, "r1", null],
    ]);
    for (const literal of ["0", "0755", "0_600", "0x_FF", "0b_101", "0o_17", "1_000"]) {
        check(`asm { ADD r1,r0,r0,${literal} }`, [[0, literal, "constant.numeric.integer.ond", literal === "0" ? 2 : 0]]);
    }
});

test("ordinary multiline asm calls do not affect following Ond code", () => {
    for (const first of ["_ = asm(", "asm("]) {
        check([first, " 1)", "var y: string = here()", "if true {", " var ADD: u32 = 1", "}"], [
            [0, "asm", call], [1, "1", "constant.numeric.integer.ond"],
            [2, "var", "storage.type.declaration.ond"], [2, "here", "support.function.builtin.ond"],
            [3, "if", "keyword.control.ond"], [4, "ADD", null],
        ]);
    }
});

test("binding comments are whitespace and RHS comparisons stay ordinary", () => {
    for (const header of [
        "asm(/* input */ r1 <- value, /* output */ r2 -> output)",
        "asm(r1 /* input */ <- value, r2 /* output */ -> output)",
    ]) {
        check(header + " { ADD r2,r1,r0,0 }", [[0, "r1", register], [0, "r2", register], [0, "<-", "keyword.operator.ond"], [0, "/*", "comment.block.ond"], [0, "ADD", keyword]]);
    }
    check(["asm(", " /* input */ r1 /* direction */ <- r1<-rhs,", " /* output */ r2 /* direction */ -> output,", ") { ADD r2,r1,r0,0 }"], [
        [0, "asm", call], [1, "r1", register], [1, "r1", "!variable.other.readwrite.ond", 1],
        [1, "/*", "comment.block.ond"], [1, "/*", "comment.block.ond", 1],
        [2, "r2", register], [3, "ADD", keyword],
    ]);
    check(["asm(r1 <- value +", " r1<-rhs) { ADD r2,r1,r0,0 }"], [[1, "r1", "!variable.other.readwrite.ond"], [1, "ADD", keyword]]);
});

test("ordinary role variables keep conversion and subsequent declarations", () => {
    for (const separator of [" ", " /* conversion */ "]) {
        check(["var role: u8 = 1", "var converted: u32 = role" + separator + "as u32", "var next: string = here()"], [
            [1, "role", null], [1, "as", "keyword.operator.word.ond"],
            [2, "var", "storage.type.declaration.ond"], [2, "here", "support.function.builtin.ond"],
        ]);
    }
    check("role asMode { var value: u32 = 1 }", [[0, "role", keyword], [0, "asMode", type]]);
});

test("ordinary asm calls close before an independent block", () => {
    for (const prefix of ["", "_ = "]) {
        for (const args of ["()", "(1)", "(value, nested(1))", "(/* ordinary */ 1)", "(\n 1)", "(\n value, nested(1))", "(\n /* ordinary */ 1)"]) {
            const callLines = (prefix + "asm" + args).split("\n");
            // Ordinary arguments resolve the prefix as a call. No provisional frame
            // may remain after its closing parenthesis to capture a later block.
            const states = [];
            tokenize(callLines, grammar, states);
            assert.equal(states.at(-1), 1, `ordinary call left an open grammar frame: ${callLines}`);
            const block = callLines.length;
            check([...callLines, "/* independent block */", "{ var ADD: string = here() }", "if true { var next: u32 = 1 }"], [
                [0, "asm", call], [block + 1, "var", "storage.type.declaration.ond"],
                [block + 1, "here", "support.function.builtin.ond"], [block + 1, "ADD", null], [block + 2, "if", "keyword.control.ond"],
            ]);
        }
    }
});

test("empty multiline asm bindings enter a same-line body after the closing parenthesis", () => {
    for (const close of [") { ADD r2,r1,r0,0 }", ") /* body */ { ADD r2,r1,r0,0 }"]) {
        check(["asm(", " /* empty bindings */", close, "var next: string = here()"], [
            [0, "asm", call], [2, "ADD", keyword], [2, "r2", register],
            [3, "var", "storage.type.declaration.ond"], [3, "here", "support.function.builtin.ond"],
        ]);
    }
});

test("asm comparisons in member and expression calls do not create assembly state", () => {
    for (const callee of ["obj.asm", "obj . asm", "obj. asm", "_ = asm", "return asm"]) {
        for (const args of ["(r1<-rhs)", "(\n r1<-rhs)", "(/* input */ r1<-rhs)"]) {
            const source = (callee + args).split("\n");
            const states = [];
            tokenize(source, grammar, states);
            assert.equal(states.at(-1), 1, "expression call left an open grammar frame: " + source);
            check([...source, "{ var ADD: string = here() }"], [
                [source.length - 1, "r1", "!variable.other.readwrite.ond"],
                [source.length, "var", "storage.type.declaration.ond"],
                [source.length, "here", "support.function.builtin.ond"], [source.length, "ADD", null],
            ]);
        }
    }
    for (const source of ["asm { ADD r2,r1,r0,0 }", "func f() { asm { ADD r2,r1,r0,0 } }", "var x: u32 = 1; asm { ADD r2,r1,r0,0 }"]) {
        check(source, [[0, "asm", keyword], [0, "ADD", keyword], [0, "r2", register]]);
    }
});

test("terminated standalone asm comparison calls stay ordinary", () => {
    // The specification recognizes asm only when a block follows the bindings.
    // A statement semicolon or enclosing block close before that block resolves
    // even nested arguments as ordinary expressions. Newlines remain ambiguous.
    check([
        "func asm(value: bool) {}",
        "func f() { var r1: i32 = 1; var rhs: i32 = 2; asm(r1<-rhs); }",
    ], [[1, "asm", call], [1, "r1<-rhs", null]]);
    check([
        "func asm(value: bool) {}",
        "func f() { var r1: i32 = 1; var rhs: i32 = 2; asm(r1<-rhs) }",
    ], [[1, "asm", call], [1, "r1<-rhs", null]]);
    for (const args of [
        "r1<-rhs", "r1 < -rhs", "r1<-choose(rhs, nested(1))",
        "/* comparison */ r1 /* operator */ <-rhs", "r1<-rhs /* } ; */",
        'r1<-len("};")', "r1<-len(`};`)",
    ]) {
        check(`func f() { asm(${args}) }`, [[0, "asm", call], [0, "r1", null]]);
        for (const prefix of ["", "func f() { ", "func f() { /* statement */ "]) {
            const source = `${prefix}asm(${args});`;
            const states = [];
            tokenize([source], grammar, states);
            assert.equal(states.at(-1), 1, "ordinary call left an open grammar frame: " + source);
            check([source, "{ var ADD: string = here() }"], [
                [0, "asm", call], [0, "r1", null],
                [1, "ADD", null], [1, "here", "support.function.builtin.ond"],
            ]);
        }
    }
    for (const source of [
        ["asm(", " r1<-choose(rhs, nested(1)));"],
        ["asm /* spanning", " */ (r1<-rhs);"],
    ]) {
        const states = [];
        tokenize(source, grammar, states);
        assert.equal(states.at(-1), 1, "ordinary call left an open grammar frame: " + source);
        check([...source, "{ var ADD: string = here() }"], [
            [1, "r1", null], [2, "ADD", null], [2, "here", "support.function.builtin.ond"],
        ]);
    }
    check("asm(r1 <- choose(rhs, nested(1))) { ADD r2,r1,r0,0 };", [
        [0, "asm", keyword], [0, "r1", register], [0, "ADD", keyword],
    ]);
    check('asm(r1 <- len("};") /* ; */) { ADD r2,r1,r0,0 };', [
        [0, "asm", keyword], [0, "r1", register], [0, "ADD", keyword],
    ]);
});

test("statement comments preserve asm promotion without opening expression contexts", () => {
    for (const source of [
        ["func f() { /* comment */ asm(r1 <- value) { ADD r2,r1,r0,0 } }"],
        ["func f() {/*comment*/asm(r1 <- value) { ADD r2,r1,r0,0 } }"],
        ["role Debug {/*comment*/asm(r1 <- value) { ADD r2,r1,r0,0 } }"],
        ["var x: u32 = 1;/*comment*/asm(r1 <- value) { ADD r2,r1,r0,0 }"],
        ["/* comment */ asm(", " r1 <- value,", ") { ADD r2,r1,r0,0 }"],
        ["func f() { /* spanning", " comment */ asm(r1 <- value) { ADD r2,r1,r0,0 } }"],
        ["/* spanning", " comment */ asm(", " r1 <- value,", ") { ADD r2,r1,r0,0 }"],
        ["// statement comment", "asm(r1 <- value) { ADD r2,r1,r0,0 }"],
    ]) {
        const body = source.findIndex(line => line.includes("ADD"));
        check([...source, "var next: string = here()"], [
            [body, "ADD", keyword], [body, "r2", register],
            [source.length, "var", "storage.type.declaration.ond"], [source.length, "here", "support.function.builtin.ond"],
        ]);
    }
    for (const source of [
        ["_ = /*comment*/ asm(r1<-rhs)"],
        ["obj./*comment*/asm(r1<-rhs)"],
        ["_ = /* spanning", " comment */ asm(r1<-rhs)"],
        ["obj./* spanning", " comment */asm(r1<-rhs)"],
        ["/* statement comment */ _ = asm(r1<-rhs)"],
    ]) {
        const states = [];
        tokenize(source, grammar, states);
        assert.equal(states.at(-1), 1, "ordinary commented call left an open grammar frame");
        check([...source, "{ var ADD: string = here() }"], [
            [source.length - 1, "r1", "!variable.other.readwrite.ond"],
            [source.length, "ADD", null], [source.length, "here", "support.function.builtin.ond"],
        ]);
    }
});

test("comments inside an ambiguous asm argument list wait for a real binding", () => {
    for (const source of [
        ["asm( /* call comment", " */ 1)"],
        ["asm( // call comment", " 1)"],
    ]) {
        const states = [];
        tokenize(source, grammar, states);
        assert.equal(states.at(-1), 1, "ordinary commented argument left an open grammar frame");
        check([...source, "{ var ADD: string = here() }"], [
            [0, "asm", call], [1, "1", "constant.numeric.integer.ond"],
            [source.length, "ADD", null], [source.length, "var", "storage.type.declaration.ond"],
            [source.length, "here", "support.function.builtin.ond"],
        ]);
    }
    for (const source of [
        ["asm( /* binding comment", " */ r1 <- value) { ADD r2,r1,r0,0 }"],
        ["asm( // binding comment", " r1 <- value) { ADD r2,r1,r0,0 }"],
    ]) {
        check(source, [[0, "asm", call], [1, "r1", register], [1, "ADD", keyword], [1, "r2", register]]);
    }
});


test("0.7 builtins, boundaries, and removed names", () => {
    for (const name of ["new", "free", "alloc"]) check(name + "()", [[0, name, call]]);
    check("alloc[u32](1)", [[0, "alloc", "!support.function.builtin.ond"]]);
    check("len(x); cap(x); append(x, y); make([]u32, 1); here(); delete(m, k)", [
        [0, "len", "support.function.builtin.ond"],
        [0, "cap", "support.function.builtin.ond"],
        [0, "append", "support.function.builtin.ond"],
        [0, "make", "support.function.builtin.ond"],
        [0, "here", "support.function.builtin.ond"],
        [0, "delete", "support.function.builtin.ond"],
    ]);
    check("obj.here(); obj.delete(x); map(); 日本語here(); hereabouts(); thisLine(); alignof(u32)", [
        [0, "here", "entity.name.function.method.ond"],
        [0, "delete", "entity.name.function.method.ond"],
        [0, "map", call],
        [0, "here", "!support.function.builtin.ond", 1],
        [0, "thisLine", call],
        [0, "alignof", call],
    ]);
    check(["// here() make()", "var text: string = \"delete()\"; var raw: string = `append()`"], [
        [0, "here", "!support.function.builtin.ond"],
        [0, "make", "!support.function.builtin.ond"],
        [1, "delete", "!support.function.builtin.ond"],
        [1, "append", "!support.function.builtin.ond"],
    ]);
    check("var map: u32; var nested: map[string]map[u32]bool; var x = scores[key]; obj.map[k]", [
        [0, "map", "!support.type.builtin.ond"],
        [0, "map", "support.type.builtin.ond", 1],
        [0, "map", "support.type.builtin.ond", 2],
        [0, "map", "!support.type.builtin.ond", 3],
    ]);
    check("operator (v: V) +(n: i32) {}; operator (v: V) [] {}; operator (v: V) []= (n: i32) {}; operator (v: V) len() {}", [
        [0, "operator", "storage.type.declaration.ond"],
        [0, "operator", "!storage.type.declaration.ond", 1],
        [0, "operator", "!storage.type.declaration.ond", 2],
        [0, "operator", "!storage.type.declaration.ond", 3],
    ]);
    check("for role in items {}", [
        [0, "role", "!meta.role.ond"],
        [0, "in", "keyword.control.ond"],
    ]);
    check("in日本 日本string", [
        [0, "in", "!keyword.control.ond"],
        [0, "string", "!support.type.builtin.ond"],
    ]);
});

test("keeps named and mixed result lists scoped across lines", () => {
    check([
        "func f() -> (",
        "    name: string,",
        "    func(i32) -> (inner: u32, bool),",
        "    bool, ok: bool",
        ") { var after: string = here() }",
    ], [
        [0, "->", "punctuation.separator.return-type.ond"],
        [1, "name", "variable.other.readwrite.ond"],
        [2, "inner", "variable.other.readwrite.ond"],
        [2, "->", "punctuation.separator.return-type.ond"],
        [3, "ok", "variable.other.readwrite.ond"],
        [4, "after", "!variable.other.readwrite.ond"],
        [4, "here", "support.function.builtin.ond"],
    ]);
});

test("accepts return lists after newlines or comments and scopes inline structs", () => {
    check(["func f() ->", "(value: u32, ok: bool) {}"], [
        [0, "->", "punctuation.separator.return-type.ond"],
        [1, "value", "variable.other.readwrite.ond"], [1, "ok", "variable.other.readwrite.ond"],
    ]);
    check(["func f() -> /* comment */ (value: u32, ok: bool) {}"], [
        [0, "->", "punctuation.separator.return-type.ond"], [0, "comment", "comment.block.ond"],
        [0, "value", "variable.other.readwrite.ond"],
    ]);
    check("func f() -> (entry: struct { field: u32 }, ok: bool) {}", [
        [0, "entry", "variable.other.readwrite.ond"],
        [0, "field", "!variable.other.readwrite.ond"], [0, "ok", "variable.other.readwrite.ond"],
    ]);
});

test("recognizes multiline map pointers and arithmetic operator declarations", () => {
    check(["var index: map[", "    Key]string; map[k] = 42"], [
        [0, "map", "support.type.builtin.ond"], [1, "map", "!support.type.builtin.ond"],
    ]);
    check("var index: map[u32]*Counter; operator (左: 数) +(右: 数) -> 数 {}", [
        [0, "map", "support.type.builtin.ond"],
        [0, "operator", "storage.type.declaration.ond"],
    ]);
});

test("allows comments between builtins, members, types, and result names", () => {
    check(["obj. /* note */ here(); obj. delete(k)"], [
        [0, "note", "comment.block.ond"],
        [0, "here", "entity.name.function.method.ond"],
        [0, "delete", "entity.name.function.method.ond"],
    ]);
    check(["here /* note */ (); make /* create */ (map /* K */ [Key] /* V */ string)"], [
        [0, "here", "support.function.builtin.ond"],
        [0, "note", "comment.block.ond"],
        [0, "make", "support.function.builtin.ond"],
        [0, "create", "comment.block.ond"],
        [0, "map", "support.type.builtin.ond"],
        [0, "K", "comment.block.ond"],
        [0, "V", "comment.block.ond"],
    ]);
    check("func f() -> (name /*note*/: string) {}", [
        [0, "name", "variable.other.readwrite.ond"],
        [0, "note", "comment.block.ond"],
    ]);
});

test("keeps indexed map variables distinct from map types", () => {
    const mapType = "support.type.builtin.ond";
    for (const expression of ["map[0] * 2", "map[i]*factor", "map[i] as u32", "map[i][0]", "map[i]"]) {
        check(`return ${expression}`, [[0, "map", "!" + mapType]]);
    }
    for (const source of [
        "var named: map",
        "var field: u32 = map[i]*factor",
        "var x: S = S{ Value: map[i] * n }",
        "var x = data[:map[i]*n]",
        "var x = data[0:map[i]*n]",
        "case 1: map[i] *= n",
        "var value = make([]u32, map[i]*factor)",
    ]) {
        check(source, [[0, "map", "!" + mapType]]);
    }
    check("x := map[i]*factor", [[0, ":=", "keyword.operator.ond"], [0, "map", "!" + mapType]]);
    check("var byKey: map[/* key ] ! */ u32]string", [
        [0, "map", mapType], [0, "key", "comment.block.ond"],
    ]);
    check("var nested: *[2][]map[u32]map[string]*Counter", [
        [0, "map", mapType], [0, "map", mapType, 1],
    ]);
    for (const source of [
        ["type T map[K]*V"],
        ["var value = make(map[K]*V, 4)"],
        ["var value = other as map[K]*V"],
        ["func f() -> map[K]*V {}"],
        ["func f() -> (map[K]*V, ok: bool) {}"],
        ["func f(v: ...map[K]*V) {}"],
        ["func ふ(x: map[K]*V) {}"],
        ["func (v: V) F(x: map[K]*V) {}"],
        ["operator (v: V) +(other: map[K]*V) -> V {}"],
        ["type Callback func(map[K]*V) -> V"],
        ["type T struct { V: map[K]*V }"],
        ["type T interface { M(map[K]*V) }"],
        ["type T interface { 日本語(map[K]*V) }"],
        ["type ( Index map[K]*V )"],
        ["var (", "  index: map[K]*V )"],
        ["var value: /* type", " */ []map[K]*V"],
        ["var value = make(", "    map[K]*V, 4)"],
    ]) {
        check(source, [[source.length - 1, "map", mapType]]);
    }
    check(["var next: map[", "    /* key ] */ K]V; return map[i]*factor"], [
        [0, "map", mapType], [1, "key", "comment.block.ond"], [1, "map", "!" + mapType],
    ]);
    check("type T struct { here: func() -> string }", [[0, "func", "storage.type.declaration.ond"]]);
});

test("keeps member calls scoped after a newline or comment at the accessor", () => {
    const method = "entity.name.function.method.ond";
    for (const [source, commentScope] of [
        [["s.", " here()"], null],
        [["s. /* note", " */ here()"], "comment.block.ond"],
        [["s. // note", " here()"], "comment.line.double-slash.ond"],
    ]) {
        check([...source, "here()"], [
            [0, ".", "punctuation.accessor.ond"], [1, "here", method],
            [1, "here", "!support.function.builtin.ond"], [2, "here", "support.function.builtin.ond"],
            ...(commentScope ? [[0, "note", commentScope]] : []),
        ]);
    }
    check(["s.", "field, here()", "s.field", "here()"], [
        [1, "field", "!" + method], [1, "here", "support.function.builtin.ond"],
        [2, "field", "!" + method], [3, "here", "support.function.builtin.ond"],
    ]);
});

test("balances make arguments and limits the map type context to the first argument", () => {
    check("asm(r1 <- len(make([]u32, 1))) { ADD r2,r1,r0,0 }", [
        [0, "make", "support.function.builtin.ond"], [0, "ADD", keyword],
    ]);
    check(["var (", " x = make([]u32, 4)", " n: map[K]*V", ")"], [
        [2, "map", "support.type.builtin.ond"],
    ]);
    check(["var (", " x = make(map[K]*V, choose((1), map[i]*factor), map[j]*factor)", " n: map[K]*V", ")"], [
        [1, "map", "support.type.builtin.ond"], [1, "map[i]", "!support.type.builtin.ond"],
        [1, "map[j]", "!support.type.builtin.ond"], [2, "map", "support.type.builtin.ond"],
    ]);
});

test("recognizes interface parameters after a comment", () => {
    check("type T interface { M /* gap */ (map[K]*V) }", [
        [0, "gap", "comment.block.ond"], [0, "map", "support.type.builtin.ond"],
    ]);
});

test("balances a receiver before parsing method parameters", () => {
    check("func (v: V /* gap ) */) F(x: map[K]*V) {}", [
        [0, "gap", "comment.block.ond"], [0, "map", "support.type.builtin.ond"],
    ]);
    check(["func (v:", " V) F(x: map[K]*V) {}", "here()"], [
        [1, "map", "support.type.builtin.ond"], [2, "here", "support.function.builtin.ond"],
    ]);
});

test("keeps declaration names across newlines and comments", () => {
    check(["var a,", " b: map[u32]*Counter = map[i]*factor"], [
        [1, "map", "support.type.builtin.ond"], [1, "map[i]", "!support.type.builtin.ond"],
    ]);
    check(["var a, /* c", " */ b: map[u32]*Counter"], [
        [0, "/*", "comment.block.ond"], [1, "map", "support.type.builtin.ond"],
    ]);
});

test("recognizes a raw pointer type across a comment", () => {
    check("var p: raw /* address */ *map[u32]*Counter", [
        [0, "address", "comment.block.ond"], [0, "map", "support.type.builtin.ond"],
    ]);
});

test("continues type contexts after a declaration keyword at the end of a line", () => {
    const definitions = [
        ["type T struct", "{ F: map[u32]*u32 }"],
        ["type T interface /* gap", " */ { M(map[u32]*u32) }"],
        ["type T func", " (map[u32]*u32)"],
        ["func // note", " Apply(x: map[u32]*u32) {}"],
        ["func // note", " (v: V) F(x: map[u32]*u32) {}"],
        ["type", " Index map[u32]*u32"],
        ["type", " ( Index map[u32]*u32 )"],
        ["type // alias", " Index map[u32]*u32"],
        ["type // grouped)", " ( Index map[u32]*u32 )"],
        ["var", " ( m: map[u32]*u32 )"],
        ["const /* gap", " */ ( m: map[u32]*u32 = nil )"],
    ];
    for (const source of definitions) {
        check([...source, "return map[i]*factor"], [
            [1, "map", "support.type.builtin.ond"], [2, "map", "!support.type.builtin.ond"],
        ]);
    }
    check(definitions[1], [[0, "gap", "comment.block.ond"]]);
    check(definitions[3], [[0, "note", "comment.line.double-slash.ond"], [1, "Apply", label]]);
    check(definitions[7], [[0, "alias", "comment.line.double-slash.ond"]]);
    check(definitions[8], [[0, "grouped)", "comment.line.double-slash.ond"]]);
});

test("keeps closing delimiters inside declaration comments", () => {
    for (const source of [
        ["func // note)", " Apply(x: map[u32]*u32) {}"],
        ["func // note)", " (v: V) Apply(x: map[u32]*u32) {}"],
        ["type T func // note)", " (map[u32]*u32)"],
        ["var // note)", " ( m: map[u32]*u32 )"],
        ["const // note)", " ( m: map[u32]*u32 = nil )"],
        ["type T struct // note}", " { F: map[u32]*u32 }"],
        ["type T interface // note}", " { M(map[u32]*u32) }"],
    ]) {
        check([...source, "return map[i]*factor"], [
            [0, "note", "comment.line.double-slash.ond"],
            [1, "map", "support.type.builtin.ond"],
            [1, "map", "!comment.line.double-slash.ond"],
            [2, "map", "!support.type.builtin.ond"],
        ]);
    }
});

test("recognizes map element types after an array or slice literal prefix", () => {
    for (const source of [
        "var a = []map[u32]*u32{}",
        "var a = [1]map[u32]*u32{}",
        "var a = [...]map[u32][]u32{}",
        "var a = []/* element */map[u32]*u32{}",
        "var a = []*map[u32]*u32{}",
        "var a = [1]*map[u32]*u32{}",
        "var a = [...]*map[u32]*u32{}",
        "var a = [1]raw *map[u32]*u32{}",
        "return /* value */ [1]*map[u32]*u32{}",
    ]) {
        check(source, [[0, "map", "support.type.builtin.ond"]]);
    }
    for (const expression of ["map[i]*n", "a[0]*map[i]*n", "a [0]*map[i]*n", "a[map[i]*n]", "map[k]*V{}", "a[0]*map[k]*V{}", "a /* gap */ [0]*map[i]*n"]) {
        check(`return ${expression}`, [[0, "map", "!support.type.builtin.ond"]]);
    }
});

test("only starts an array literal type when a bracket follows operand comments", () => {
    for (const prefix of ["[1]", "[]"]) {
        check(["var a = /* gap", ` */ ${prefix}*map[u32]*u32{}`], [
            [0, "gap", "comment.block.ond"], [1, "map", "support.type.builtin.ond"],
        ]);
    }
    check(["var x = /* gap", " */ *map[i]*n"], [
        [0, "gap", "comment.block.ond"], [1, "map", "!support.type.builtin.ond"],
    ]);
});

test("resumes a grouped declaration after a multiline comment", () => {
    for (const source of [
        ["var ( /* fake )", " */ a: map[u32]*u32", ")"],
        ["type (", " /* fake )", " */ T map[u32]*u32", ")"],
        ["var ( a: u32; /* fake )", " */ b: map[u32]*u32", ")"],
        ["type ( A u32; /* fake )", " */ B map[u32]*u32", ")"],
    ]) {
        check([...source, "return map[i]*n"], [
            [source.length - 2, "map", "support.type.builtin.ond"],
            [source.length, "map", "!support.type.builtin.ond"],
        ]);
    }
});

test("keeps arithmetic operator declarations distinct from removed operators and calls", () => {
    const declaration = "storage.type.declaration.ond";
    check(["operator (v:", " V) +(n: i32) -> V { return v }", "operator()"], [
        [0, "operator", declaration], [1, "+", "keyword.operator.ond"], [2, "operator", call],
    ]);
    for (const operator of ["+", "-", "*", "/", "%"]) {
        check(`operator (v: V) /* note */ ${operator}(n: i32) -> V { return v }`, [
            [0, "operator", declaration], [0, "note", "comment.block.ond"],
        ]);
    }
    for (const removed of ["[]", "[]=", "len()", "cap()"]) {
        check(`operator (v: V) /* note */ ${removed} {}`, [
            [0, "operator", "!" + declaration], [0, "note", "comment.block.ond"],
        ]);
    }
    check(["operator (v: V) // note", " [] {}"], [
        [0, "operator", "!" + declaration], [0, "note", "comment.line.double-slash.ond"],
    ]);
    check("operator(); operator(value) // a call", [
        [0, "operator", call], [0, "operator", call, 1], [0, "a call", "comment.line.double-slash.ond"],
    ]);
});
