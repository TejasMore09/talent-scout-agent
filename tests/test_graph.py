from scout.graph import build_graph


def test_graph_runs_start_to_end_on_a_thread() -> None:
    graph = build_graph()
    config = {"configurable": {"thread_id": "test-thread"}}

    result = graph.invoke({"request_text": "Data Analyst, Bangalore", "run_notes": []}, config)

    assert result["run_notes"] == ["received: Data Analyst, Bangalore"]
    # The checkpointer stored the final state under the same thread.
    saved = graph.get_state(config)
    assert saved.values["request_text"] == "Data Analyst, Bangalore"
    assert saved.next == ()  # nothing left to run
