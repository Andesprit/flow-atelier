"""The pull request of a folder's branch, and a flow that looks after it."""
import json

import pytest

from flow_atelier.services.workspace import git as git_service
from flow_atelier.services.workspace.requests import WAKES, described
from tests.test_api.test_work import new_chat, said, wait

HEAD = "a" * 40


def check(name, conclusion="SUCCESS", status="COMPLETED", at="1", job=7):
    return {"__typename": "CheckRun", "name": name, "workflowName": "CI", "status": status,
            "conclusion": conclusion, "startedAt": at,
            "detailsUrl": f"https://github.com/o/r/actions/runs/1/job/{job}"}


def comment(id, who="friend", place="MEMBER", **more):
    return {"id": id, "author": {"login": who}, "authorAssociation": place,
            "body": f"Words of {id}", **more}


@pytest.fixture
def github(monkeypatch):
    """What GitHub says, and what it was asked to do."""
    class Hub:
        found = {"number": 12, "title": "A discount", "url": "https://github.com/o/r/pull/12",
                 "state": "OPEN", "isDraft": False, "reviewDecision": "", "headRefOid": HEAD,
                 "mergeable": "MERGEABLE", "author": {"login": "me"}, "statusCheckRollup": [],
                 "comments": [], "reviews": []}
        asked = []

        def say(self, **change):
            self.found = {**self.found, **change}

    here, real = Hub(), git_service.run
    here.asked = []

    async def run(cwd, *args, program="git", **options):
        if program != "gh":
            return await real(cwd, *args, program=program, **options)
        here.asked.append(args)
        if here.found is None:
            raise git_service.WorkspaceError('no pull requests found for branch "main"')
        return json.dumps(here.found) if args[:2] == ("pr", "view") else ""

    monkeypatch.setattr(git_service, "run", run)
    return here


def look(client, chat):
    """Look at GitHub again now, instead of in a minute."""
    work = client.app.state.workspace
    work.requests._read.clear()
    client.portal.call(work.requests.look, work.agents[chat])
    return wait(client, chat)


def notices(view):
    return [i["text"] for i in view["items"] if i["kind"] == "notice"]


def watched(client, project, github, **change):
    chat = new_chat(client, project, "Add a discount")
    wait(client, chat)
    github.say(**change)
    response = client.patch(f"/work/chats/{chat}", json={"minds": True})
    assert response.status_code == 200, response.text
    return chat


def test_a_pull_request_opens_in_its_own_worktree(serve, project, github, monkeypatch):
    client = serve()
    github.say(headRefName="feature", isCrossRepository=False, headRepositoryOwner={"login": "o"})
    ask, real = {"space": str(project), "number": 12}, git_service.run

    async def run(cwd, *args, program="git", **options):
        if args[:2] == ("pr", "checkout"):
            github.asked.append(args)
            return await real(cwd, "checkout", "-b", github.found["headRefName"])
        return await real(cwd, *args, program=program, **options)

    monkeypatch.setattr(git_service, "run", run)
    first = client.post("/work/pull-request/open", json=ask)
    assert first.status_code == 200, first.text
    assert first.json()["path"].endswith("pr-12") and first.json()["branch"] == "feature"
    [tree] = client.get("/work/spaces").json()["spaces"][0]["worktrees"]
    assert (tree["branch"], tree["managed"]) == ("feature", True)
    # The second time it is there already.
    assert client.post("/work/pull-request/open", json=ask).json() == first.json()
    assert len([a for a in github.asked if a[:2] == ("pr", "checkout")]) == 1

    async def fails(cwd, *args, program="git", **options):
        if args[:2] == ("pr", "checkout"):
            raise git_service.WorkspaceError("no network")
        return await real(cwd, *args, program=program, **options)

    monkeypatch.setattr(git_service, "run", fails)
    github.say(headRefName="feature", isCrossRepository=True, headRepositoryOwner={"login": "ann"})
    assert client.post("/work/pull-request/open", json={**ask, "number": 13}).json()["detail"] == "no network"
    assert len(client.get("/work/spaces").json()["spaces"][0]["worktrees"]) == 1


def test_a_pull_request_is_described_with_its_checks(serve, project, github):
    client = serve()
    space = {"space": str(project)}
    github.say(reviewDecision="CHANGES_REQUESTED", mergeable="CONFLICTING", statusCheckRollup=[
        check("test", "FAILURE", at="1"), check("test", at="2"), check("lint", "TIMED_OUT", job=9),
        check("docs", "", "IN_PROGRESS"), {"context": "deploy", "state": "PENDING"}])
    found = client.get("/work/pull-request", params=space).json()["pull_request"]
    assert [(c["name"], c["state"]) for c in found["checks"]] == [
        ("CI / lint", "failed"), ("CI / docs", "running"), ("CI / test", "passed"),
        ("deploy", "running")]
    assert (found["review"], found["conflicts"], found["draft"]) == ("changes", True, False)
    assert "gh run view --job 9 --log-failed" in found["fix"]
    assert "conflicts" in found["fix"]
    # Every open page asks, but GitHub is asked once.
    client.get("/work/pull-request", params=space)
    assert len(github.asked) == 1


def test_nothing_to_fix_and_no_pull_request(serve, project, github):
    assert described({**github.found, "statusCheckRollup": [check("a")]})["fix"] is None
    github.found = None
    client = serve()
    found = client.get("/work/pull-request", params={"space": str(project)})
    assert found.json() == {"pull_request": None}


def test_only_what_the_person_saw_is_merged(serve, project, github):
    client = serve()
    space = {"space": str(project)}
    assert client.post("/work/pull-request/merge", json={
        **space, "method": "squash", "head": HEAD}).status_code == 204
    client.post("/work/pull-request/merge", json={
        **space, "method": "rebase", "head": HEAD, "wait": True})
    client.post("/work/pull-request/ready", json=space)
    assert github.asked == [
        ("pr", "merge", "--squash", "--match-head-commit", HEAD),
        ("pr", "merge", "--rebase", "--match-head-commit", HEAD, "--auto"), ("pr", "ready")]
    assert client.post("/work/pull-request/merge", json={
        **space, "method": "--admin", "head": HEAD}).status_code == 422


def test_an_agent_hears_of_failed_checks_once_they_are_all_done(serve, project, github):
    client = serve(turns=[{"chunks": ["made it"]}, {"chunks": ["fixed it"]}, {"chunks": ["again"]}])
    chat = watched(client, project, github, statusCheckRollup=[
        check("lint", "FAILURE"), check("test", "", "IN_PROGRESS")])
    view = look(client, chat)
    assert view["detail"]["minds"] == 12
    assert said(view) == ["made it"]

    github.say(statusCheckRollup=[check("lint", "FAILURE"), check("test")])
    assert said(look(client, chat)) == ["made it", "fixed it"]
    view = look(client, chat)
    assert said(view) == ["made it", "fixed it"], "the same failure is told once"
    asked = [i for i in view["items"] if i["kind"] == "user"][-1]
    assert asked["flows"] == [{"id": "", "title": "Pull request #12: CI / lint failed",
                               "url": "https://github.com/o/r/pull/12"}]
    assert "--log-failed" in asked["text"]

    github.say(headRefOid="b" * 40)
    assert said(look(client, chat)) == ["made it", "fixed it", "again"]


def test_the_person_hears_the_good_news_and_the_end(serve, project, github):
    client = serve(turns=[{"chunks": ["made it"]}])
    chat = watched(client, project, github)
    github.say(statusCheckRollup=[check("test")])
    view = look(client, chat)
    assert notices(view) == ["All checks of pull request #12 passed."]
    assert view["detail"]["state"] == "done"
    assert notices(look(client, chat)) == notices(view)
    github.say(state="MERGED")
    view = look(client, chat)
    assert notices(view)[-1] == "Pull request #12 was merged."
    assert view["detail"]["minds"] is None
    assert said(view) == ["made it"], "no turn was spent on it"


def test_comments_reach_the_agent_only_from_people_of_the_repository(serve, project, github):
    client = serve(turns=[{"chunks": ["made it"]}, {"chunks": ["answered"]}])
    chat = watched(client, project, github, comments=[comment("old")])
    github.say(comments=[comment("old"), comment("mine", "me", viewerDidAuthor=True),
                         comment("stranger", "eve", "NONE")])
    view = look(client, chat)
    assert said(view) == ["made it"]
    assert "eve wrote on pull request #12" in notices(view)[-1]
    assert "Words of" not in json.dumps(view["items"])

    github.say(reviews=[comment("review", state="CHANGES_REQUESTED")])
    view = look(client, chat)
    assert said(view) == ["made it", "answered"]
    text = [i for i in view["items"] if i["kind"] == "user"][-1]["text"]
    assert "Words of review" in text and "asked for changes" in text
    assert "pulls/12/comments" in text


def test_a_flow_does_not_go_on_for_ever_by_itself(serve, project, github):
    client = serve(turns=[{"chunks": ["tried"]}] * (WAKES + 2))
    chat = watched(client, project, github)
    for number in range(WAKES + 1):
        github.say(headRefOid=f"{number:040x}", statusCheckRollup=[check("test", "FAILURE")])
        view = look(client, chat)
    assert said(view) == ["tried"] * (WAKES + 1), "the first was for the person"
    assert view["detail"]["minds"] is None
    assert "stopped looking after it" in notices(view)[-1]


def test_a_flow_without_a_pull_request_has_nothing_to_look_after(serve, project, github):
    github.found = None
    client = serve(turns=[])
    chat = new_chat(client, project)
    response = client.patch(f"/work/chats/{chat}", json={"minds": True})
    assert response.status_code == 422
    assert "no open pull request" in response.text


def test_open_issues_and_pull_requests_can_be_named(serve, project, monkeypatch):
    client = serve()
    lists = {"issue": [{"number": 3, "title": "Count is wrong", "updatedAt": "2026-01-01"}],
             "pr": [{"number": 4, "title": "Fix the count", "updatedAt": "2026-01-02"}]}
    real = git_service.run

    async def run(cwd, *args, program="git", **options):
        if program != "gh":
            return await real(cwd, *args, program=program, **options)
        if lists[args[0]] is None:
            raise git_service.WorkspaceError(f"{args[0]}s are turned off")
        return json.dumps(lists[args[0]])

    monkeypatch.setattr(git_service, "run", run)

    def ask():
        return client.get("/work/issues", params={"space": str(project)})

    assert [(i["kind"], i["number"]) for i in ask().json()] == [("pr", 4), ("issue", 3)]
    lists["issue"] = None
    assert [i["number"] for i in ask().json()] == [4]
    lists["pr"] = None
    assert ask().status_code == 422


def test_a_repository_that_is_only_here_goes_to_github(serve, project, github):
    client = serve()
    body = {"space": str(project), "name": "team/shop"}
    assert client.post("/work/publish", json=body).status_code == 200
    assert client.post("/work/publish", json={**body, "private": False}).status_code == 200
    assert [args[2:4] for args in github.asked if args[0] == "repo"] == [
        ("team/shop", "--private"), ("team/shop", "--public")]
    for name in ("--public", "a b", "a/b/c", ""):
        assert client.post("/work/publish", json={**body, "name": name}).status_code == 422
