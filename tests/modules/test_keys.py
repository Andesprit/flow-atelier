"""Keys and passwords that are written out in a text."""
import pytest

from flow_atelier.modules.keys import LEFT_OUT, find_keys, inputs_with_keys, leave_out_keys
from flow_atelier.schemas.conduit import Conduit

KEY = "a1B2" * 6


@pytest.mark.parametrize("text, kept", [
    (f"deploy --with sk-ant-api03-{KEY} --region us-east-1", "deploy --with {} --region us-east-1"),
    (f"git push https://x:ghp_{KEY}@github.com/a/b", "git push https://{}@github.com/a/b"),
    ("AKIAIOSFODNN7EXAMPLE", "{}"),
    ("psql postgres://bob:letmein@db/shop", "psql postgres://{}@db/shop"),
    (f"curl -H 'Authorization: Bearer {KEY}' x", "curl -H 'Authorization: Bearer {}' x"),
    (f"export API_KEY={KEY}; run", "export API_KEY={}; run"),
    (f'{{"client_secret": "{KEY}"}}', '{{"client_secret": {}}}'),
    ('password: "swordfish"', "password: {}"),
    ("mysql --password hunter2 -h db", "mysql --password {} -h db"),
    ("key: |\n  -----BEGIN RSA PRIVATE KEY-----\n  abc\n  -----END RSA PRIVATE KEY-----\nx",
     "key: |\n  {}\nx"),
])
def test_a_key_is_found_and_left_out(text, kept):
    assert len(find_keys(text)) == 1
    assert leave_out_keys(text) == kept.format(LEFT_OUT)
    assert not find_keys(leave_out_keys(text))


@pytest.mark.parametrize("text", [
    "export API_KEY=$KEY", 'TOKEN="${TOKEN}"', "token: {{inputs.token}}", "Bearer $TOKEN",
    "password: The password of the test user", 'token = os.environ["TOKEN_2"]',
    "api_key: <your key here 1>", "password=$(cat file1)", "--token-file /etc/keys/file1",
    "max_tokens: 4096", "tokenizer: cl100k_base_long", "--secret=stripe-production:3",
    "git clone https://github.com/a/b", "ssh://git@github.com:22/x", "the password field2 is empty",
    "secret = load_secret1(name)", "Say which token to use in step 12", "scikit sk-learn-extensions",
])
def test_a_name_for_a_key_is_no_key(text):
    assert not find_keys(text)
    assert leave_out_keys(text) == text


def test_the_lines_are_told():
    assert find_keys(f"one\ntwo\nTOKEN={KEY}\nfour ghp_{KEY}\n") == [3, 4]


def test_a_default_that_is_a_password():
    conduit = Conduit.model_validate({
        "name": "x", "description": "", "tasks": [],
        "inputs": {"db_password": {"default": "swordfish"}, "api_key": {"default": KEY},
                   "password": "The password", "token": {"default": "$TOKEN"},
                   "secret_name": {"default": "stripe"}, "goal": {"default": KEY}}})
    assert inputs_with_keys(conduit) == ["db_password", "api_key"]
