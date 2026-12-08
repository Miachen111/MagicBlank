"""Validate proposed simulation-only device messages; not a runtime receiver."""

COMMAND_FIELDS = {
    "schema_version", "command_id", "device_id", "session_id", "trigger_seq",
    "source", "device", "action", "value", "timestamp_ms",
}
STATE_FIELDS = {
    "schema_version", "command_id", "device_id", "session_id", "source",
    "result", "reported_state", "observation", "error", "timestamp_ms",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate_common(message, fields):
    require(isinstance(message, dict) and set(message) == fields, "Unexpected draft fields")
    require(type(message["schema_version"]) is int and message["schema_version"] == 1, "Invalid draft version")
    for key in ("command_id", "device_id", "session_id"):
        require(isinstance(message[key], str) and bool(message[key].strip()), f"Invalid {key}")
    require(message["source"] == "simulated", "Draft accepts simulated only")
    require(type(message["timestamp_ms"]) is int and message["timestamp_ms"] >= 0, "Invalid timestamp")


def validate_command(command):
    validate_common(command, COMMAND_FIELDS)
    require(type(command["trigger_seq"]) is int and command["trigger_seq"] > 0, "Invalid trigger_seq")
    require(command["device"] == "led" and command["action"] == "set", "Draft supports LED set only")
    require(type(command["value"]) is bool, "LED value must be a JSON boolean")


def validate_state(state):
    validate_common(state, STATE_FIELDS)
    require(state["result"] in ("applied", "rejected", "failed"), "Invalid result; timeout belongs to UI")
    require(state["observation"] == "simulation", "Draft reports simulation only")
    reported = state["reported_state"]
    require(isinstance(reported, dict) and set(reported) == {"led"}, "Invalid reported_state")
    require(reported["led"] is None or type(reported["led"]) is bool, "Invalid reported LED")
    if state["result"] == "applied":
        require(type(reported["led"]) is bool and state["error"] is None, "Applied requires a known simulated state and no error")
    else:
        require(isinstance(state["error"], str) and bool(state["error"].strip()), "Rejected/failed requires an error code")


def validate_pair(command, state):
    validate_command(command)
    validate_state(state)
    for key in ("command_id", "device_id", "session_id", "source"):
        require(command[key] == state[key], f"Response does not match {key}")
    if state["result"] == "applied":
        require(state["reported_state"]["led"] == command["value"], "Applied LED differs from requested value")


def validate_examples(document):
    require(isinstance(document, dict) and set(document) == {"draft_version", "status", "cases"}, "Invalid draft document")
    require(type(document["draft_version"]) is int and document["draft_version"] == 1, "Invalid draft document version")
    require(document["status"] == "pending_team_review", "Draft review status must remain explicit")
    cases = document["cases"]
    require(isinstance(cases, list) and bool(cases), "Missing device draft cases")
    names, command_ids, triggers = set(), set(), set()
    for case in cases:
        require(isinstance(case, dict) and set(case) == {"name", "command", "state"}, "Invalid draft case")
        require(isinstance(case["name"], str) and bool(case["name"].strip()) and case["name"] not in names, "Invalid/duplicate case name")
        names.add(case["name"])
        command, state = case["command"], case["state"]
        validate_pair(command, state)
        require(command["command_id"] not in command_ids, "Examples must describe distinct commands")
        command_ids.add(command["command_id"])
        trigger = (command["device_id"], command["session_id"], command["trigger_seq"])
        require(trigger not in triggers, "Same triggering event must not create another command_id")
        triggers.add(trigger)
    return len(cases)
