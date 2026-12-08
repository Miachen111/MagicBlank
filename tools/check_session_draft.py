"""Validate proposed v1 3-step session handshake messages; not a runtime receiver."""

HELLO_FIELDS = {
    "schema_version", "device_id", "session_id", "source", "mode", "timestamp_ms",
}
READY_FIELDS = {
    "schema_version", "device_id", "session_id", "source",
    "handshake_nonce", "expires_in_ms", "timestamp_ms",
}
ACK_FIELDS = {
    "schema_version", "device_id", "session_id", "source",
    "handshake_nonce", "timestamp_ms",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate_common(message, fields):
    require(isinstance(message, dict) and set(message) == fields, "Unexpected handshake fields")
    require(type(message["schema_version"]) is int and message["schema_version"] == 1, "Invalid handshake version")
    for key in ("device_id", "session_id"):
        require(isinstance(message[key], str) and bool(message[key].strip()), f"Invalid {key}")
    require(message["source"] in ("vision", "simulated"), "Invalid handshake source")
    require(type(message["timestamp_ms"]) is int and message["timestamp_ms"] >= 0, "Invalid timestamp")


def validate_hello(hello):
    validate_common(hello, HELLO_FIELDS)
    require(hello["mode"] in ("surface_touch", "pinch"), "Invalid handshake mode")


def validate_ready(ready):
    validate_common(ready, READY_FIELDS)
    require(isinstance(ready["handshake_nonce"], str) and bool(ready["handshake_nonce"].strip()), "Invalid handshake_nonce")
    require(type(ready["expires_in_ms"]) is int and 1000 <= ready["expires_in_ms"] <= 30000, "Invalid expires_in_ms")


def validate_ack(ack):
    validate_common(ack, ACK_FIELDS)
    require(isinstance(ack["handshake_nonce"], str) and bool(ack["handshake_nonce"].strip()), "Invalid handshake_nonce")


def validate_sequence(hello, ready, ack):
    validate_hello(hello)
    validate_ready(ready)
    validate_ack(ack)
    for key in ("device_id", "session_id", "source"):
        require(hello[key] == ready[key] == ack[key], f"Handshake mismatch on {key}")
    require(ready["handshake_nonce"] == ack["handshake_nonce"], "Ack nonce does not match ready nonce")


def validate_examples(document):
    require(isinstance(document, dict) and set(document) == {"draft_version", "status", "cases"}, "Invalid session draft document")
    require(type(document["draft_version"]) is int and document["draft_version"] == 1, "Invalid session draft version")
    require(document["status"] == "pending_team_review", "Session draft status must remain pending_team_review")
    cases = document["cases"]
    require(isinstance(cases, list) and bool(cases), "Missing session draft cases")
    names, sessions, nonces = set(), set(), set()
    for case in cases:
        require(isinstance(case, dict) and set(case) == {"name", "hello", "ready", "ack"}, "Invalid session draft case")
        require(isinstance(case["name"], str) and bool(case["name"].strip()) and case["name"] not in names, "Invalid/duplicate case name")
        names.add(case["name"])
        validate_sequence(case["hello"], case["ready"], case["ack"])
        require(case["hello"]["session_id"] not in sessions, "Duplicate session_id in examples")
        sessions.add(case["hello"]["session_id"])
        require(case["ready"]["handshake_nonce"] not in nonces, "Duplicate handshake_nonce in examples")
        nonces.add(case["ready"]["handshake_nonce"])
    return len(cases)
