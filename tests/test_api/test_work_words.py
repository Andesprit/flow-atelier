"""From a name in the code to where it is defined, and to where it is used."""
import pytest

from flow_atelier.services.workspace import words

DEFINITIONS = [
    ("load", "def load(self, path):"),
    ("load", "    async def load(path: str) -> None:"),
    ("load", "def self.load(path)"),
    ("Repo", "class Repo(Base):"),
    ("Repo", "export default class Repo extends Base {"),
    ("LIMIT", "LIMIT = 40"),
    ("LIMIT", "LIMIT: int = 40"),
    ("LIMIT", "#define LIMIT 40"),
    ("LIMIT", "    public static final int LIMIT = 40;"),
    ("load", "export async function load(path: string) {"),
    ("load", "export const load = async (path: string) =>"),
    ("load", "  load: (path: string) => read(path),"),
    ("load", "  async load(path: string): Promise<void> {"),
    ("load", "  public List<String> load(String path) throws IOException {"),
    ("load", "static int load(const char *path) {"),
    ("Load", "func (r *Repo) Load(path string) error {"),
    ("load", "pub fn load(path: &str) -> Result<(), Error> {"),
    ("Props", "interface Props {"),
    ("Props", "type Props = {"),
    ("Kind", "enum class Kind { A, B }"),
    ("users", "CREATE TABLE users ("),
]
OTHERS = [
    ("load", "    load(path)"),
    ("load", "return load(path)"),
    ("load", "if load(path) {"),
    ("load", "    if (load(path)) {"),
    ("load", 'load("a file", () => {'),
    ("load", "await load(path) {"),
    ("load", "from files import load"),
    ("load", "const text = load(path);"),
    ("load", "const loaded = load;"),
    ("load", "class load_all:"),
    ("load", "repo.load = other"),
    ("load", "if load == 3:"),
    ("LIMIT", "    if size > LIMIT:"),
]


@pytest.mark.parametrize(("word", "line"), DEFINITIONS)
def test_a_line_that_defines_a_name(word, line):
    assert any(look.search(line) for look in words._defines(word))


@pytest.mark.parametrize(("word", "line"), OTHERS)
def test_a_line_that_only_uses_it(word, line):
    assert not any(look.search(line) for look in words._defines(word))


def ask(client, project, word, path, line):
    answer = client.get("/work/word", params={
        "space": str(project), "word": word, "path": path, "line": line})
    assert answer.status_code == 200, answer.text
    found = answer.json()
    return found["defines"], [(hit["path"], hit["line"]) for hit in found["hits"]]


def test_a_name_leads_to_its_definition_and_from_there_to_its_uses(serve, project):
    (project / "lib").mkdir()
    (project / "web").mkdir()
    (project / "lib/files.py").write_text("import os\n\ndef load(path):\n    return path\n")
    (project / "app.py").write_text("from lib.files import load\n\nload('a')\nx = 1 # load\n")
    (project / "web/files.ts").write_text("export function load() {}\n")
    (project / "web/page.tsx").write_text("load()\n")
    (project / "built.py").write_text("def load(): pass;" + "x" * 600)
    client = serve()
    assert ask(client, project, "load", "app.py", 3) == (True, [("lib/files.py", 3)])
    assert ask(client, project, "load", "web/page.tsx", 1) == (True, [("web/files.ts", 1)])
    defines, uses = ask(client, project, "load", "lib/files.py", 3)
    assert not defines and set(uses) == {
        ("app.py", 1), ("app.py", 3), ("app.py", 4), ("web/files.ts", 1), ("web/page.tsx", 1)}
    assert ask(client, project, "nowhere", "app.py", 1) == (False, [])
    assert ask(client, project, "a.*b", "app.py", 1) == (False, [])
    assert client.get("/work/word", params={
        "space": "/", "word": "x", "path": "a", "line": 1}).status_code == 422
