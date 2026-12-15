
import re, json, pathlib
BT = chr(96); D = chr(36)
ROLE = BT + D + "{role}_site" + BT
root = pathlib.Path("/workspace/agentic-linkscout/tests/linking")
t = root/"linking.test.mjs"
s = t.read_text()
s = s.replace('../../skills/agentify-website/runtime/', '../../site/runtime/')
s = s.replace('static REPO = fileURLToPath(new URL("../../", import.meta.url));',
  'static REPO = process.env.AGENTIC_WEB || "/tmp/agentic-web/";\n\n  /**\n   * This project (ScoutAhead).\n   */\n  static PROJECT = fileURLToPath(new URL("../../", import.meta.url));')
s = s.replace('    pizza: "http://[::1]:8083",\n  };', '    pizza: "http://[::1]:8083",\n    scout: "http://127.0.0.1:8090",\n    relay: "http://localhost:8787",\n  };',1)
s = s.replace('    pizza: "pizza site",\n  };', '    pizza: "pizza site",\n    scout: "ScoutAhead",\n  };',1)
s = s.replace('''  static DIRECTIONS = {
''', '''  static DIRECTIONS = {
    "caller-to-scout": {
      caller: "caller",
      partner: "scout",
      partnerUrl: "http://127.0.0.1:8090/link_scout",
      message: "Before I open https://www.google.com, can you ask ScoutAhead whether it is safe?",
      request: "Is https://www.google.com safe to open? Give the verdict and the main reasons.",
    },
''',1)
s = s.replace('caller: path.join(LinkingTest.REPO, "tests", "linking", "fixtures", "caller_site"),',
  'caller: path.join(LinkingTest.PROJECT, "tests", "linking", "fixtures", "caller_site"),\n      scout: path.join(LinkingTest.PROJECT, "site"),\n      relay: path.join(LinkingTest.PROJECT, "tests", "linking", "fixtures", "relay_stub"),')
s = s.replace('''  static readFor(role) {
''', '''  static readFor(role) {
    if (role === "scout") {
      return {
        tool: "website_check_link",
        key: "verdict",
        args: {
          url: "https://www.google.com",
        },
      };
    }
''',1)
old = 'const folder = path.join(LinkingTest.REPO, "tests", "linking", "fixtures", ' + ROLE + ');'
assert old in s
s = s.replace(old, 'const folder = path.join(role === "caller" ? LinkingTest.PROJECT : LinkingTest.REPO, "tests", "linking", "fixtures", ' + ROLE + ');')
s = s.replace('test("L8 the guesthouse keeps', 'test("L8 ScoutAhead keeps the skill\'s runtime and builds clean", LinkingTest.testScoutBuild);\ntest("L8 the guesthouse keeps',1)
s = s.replace("// Every direction runs every case in CASES.", '''LinkingTest.testScoutBuild = async function testScoutBuild() {
  const site = path.join(LinkingTest.PROJECT, "site");
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(LinkingTest.REPO, "skills", "agentify-website", "scripts", "build_network.mjs"),
    path.join(site, "link_scout.hocon"), "--manifest", path.join(site, "agent-manifest.json"), "--check",
  ]);
  assert.match(stdout, /OK: these files are up to date/);
  assert.doesNotMatch(stdout, /warning/i, stdout);
  const skillRuntime = path.join(LinkingTest.REPO, "skills", "agentify-website", "runtime");
  for (const name of await readdir(skillRuntime, { recursive: true })) {
    if (!name.includes(".")) continue;
    assert.deepEqual(await readFile(path.join(site, "runtime", name)), await readFile(path.join(skillRuntime, name)), "runtime/" + name + " differs from the skill's copy.");
  }
};

// Every direction runs every case in CASES.''',1)
t.write_text(s)
e = root/"example_web.mjs"
e.write_text(e.read_text().replace('../../skills/agentify-website/runtime/', '../../site/runtime/'))
c = root/"fixtures/caller_site"
h = c/"marrow_point_visitor_desk.hocon"
hs = h.read_text()
hs = hs.replace('"http://127.0.0.1:8080/tidewhistle_guesthouse": "Tidewhistle Guesthouse"', '"http://127.0.0.1:8080/tidewhistle_guesthouse": "Tidewhistle Guesthouse",\n        "http://127.0.0.1:8090/link_scout": "ScoutAhead"',1)
hs = hs.replace('- For rooms, prices, house policies or bookings at Tidewhistle Guesthouse, call tidewhistle_guesthouse.', '- For rooms, prices, house policies or bookings at Tidewhistle Guesthouse, call tidewhistle_guesthouse.\n- Before the visitor opens an unfamiliar link, ask link_scout whether it is safe, giving the full link.',1)
hs = re.sub(r'("http://127\.0\.0\.1:8080/tidewhistle_guesthouse"\n)(\s*\])', lambda m: m.group(1).rstrip("\n")+',\n                "http://127.0.0.1:8090/link_scout"\n'+m.group(2), hs, count=1)
h.write_text(hs)
m = json.loads((c/"agent-manifest.json").read_text())
m["allowed_peers"].append("http://127.0.0.1:8090")
(c/"agent-manifest.json").write_text(json.dumps(m, indent=2)+"\n")
st = root/"fixtures/relay_stub/api"
st.mkdir(parents=True, exist_ok=True)
(st/"check").write_text(json.dumps({"ok": True, "url": "https://www.google.com/", "verdict": "safe", "headline": "This link looks safe", "status": "final", "reasons": ["Test fixture: stands in for the relay; no network is used."], "sources": []}))
(st/"summary").write_text(json.dumps({"ok": True, "url": "https://www.google.com/", "summary": "Test fixture summary.", "method": "fixture"}))
print("patched", s.count("scout"))
