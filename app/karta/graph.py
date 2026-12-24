"""The planning graph: ask NVIDIA, retry once when that could help, then ask Groq.

    START -> nvidia -> END        an action was chosen
               | ^____ retry      busy for a moment, server error or unusable reply
               v
              groq  -> END        same rules
"""

import asyncio
import time
from dataclasses import dataclass
from operator import add
from typing import Annotated, Any, TypedDict

import httpx2
from langchain_core.runnables import Runnable
from langchain_openai import ChatOpenAI
from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context

from .config import Settings
from .planner import TOOLS, PlanRequest, build_messages, read_action
from .providers import GROQ, NVIDIA, ProviderError, attempt

TOTAL_SECONDS = 50  # The extension gives up at 60.


@dataclass(frozen=True)
class Brain:
    """A planning model and its limits."""

    node: str
    provider: str
    model: str
    key: str
    url: str
    page_tokens: int
    seconds: float
    tool_choice: str
    options: dict[str, Any]

    def chat(self, client: httpx2.AsyncClient) -> Runnable:
        llm = ChatOpenAI(
            model=self.model, api_key=self.key, base_url=self.url, http_async_client=client, temperature=0.2,
            max_retries=0,  # The graph decides about retries.
            use_responses_api=False, extra_body=self.options,
        )
        return llm.bind_tools(TOOLS, tool_choice=self.tool_choice)


def brains(s: Settings) -> list[Brain]:
    """Models in the order to try them. With the backup off, only NVIDIA."""
    # When forced to use a tool, Nemotron often repeats a finished step instead of calling done.
    nvidia = Brain(
        "nvidia", "NVIDIA", s.planner_model, s.nvidia_key, NVIDIA, 6000, 20, "auto",
        {"max_tokens": 1200, "chat_template_kwargs": {"enable_thinking": False}},
    )
    # Groq's free tier allows 8,000 tokens a minute, prompt and reply together, so the page is cut shorter.
    groq = Brain(
        "groq", "Groq", s.backup_model, s.groq_key if s.use_backup else "", GROQ, 2500, 15, "required",
        {"max_completion_tokens": 1200, "reasoning_effort": "low", "include_reasoning": False},
    )
    return [b for b in (nvidia, groq) if b.key]


class PlanState(TypedDict, total=False):
    request: PlanRequest
    deadline: float
    tried: Annotated[list[str], add]
    errors: Annotated[list[ProviderError], add]
    action: dict
    model: str


class Planner:
    def __init__(self, settings: Settings, client: httpx2.AsyncClient):
        order = brains(settings)
        graph = StateGraph(PlanState)
        for i, brain in enumerate(order):
            following = order[i + 1].node if i + 1 < len(order) else END
            graph.add_node(brain.node, self._ask(brain, brain.chat(client)))
            graph.add_conditional_edges(brain.node, self._next(brain, following), list({brain.node, following, END}))
        graph.add_edge(START, order[0].node)
        self.graph = graph.compile()

    @staticmethod
    def _ask(brain: Brain, chat: Runnable) -> Any:
        async def node(state: PlanState) -> dict:
            if brain.node in state.get("tried", []):
                await asyncio.sleep(state["errors"][-1].wait)
            messages = build_messages(state["request"], brain.page_tokens)

            async def send() -> dict:
                return read_action(await chat.ainvoke(messages))

            seconds = min(brain.seconds, max(1.0, state["deadline"] - time.monotonic()))
            try:
                action = await attempt("plan", brain.provider, brain.model, seconds, send)
            except ProviderError as e:
                return {"tried": [brain.node], "errors": [e]}
            return {"tried": [brain.node], "action": action, "model": f"{brain.provider}: {brain.model}"}

        return node

    @staticmethod
    def _next(brain: Brain, following: str) -> Any:
        def route(state: PlanState) -> str:
            if "action" in state or state["deadline"] - time.monotonic() < 1:
                return END
            again = state["errors"][-1].retryable and state["tried"].count(brain.node) < 2
            return brain.node if again else following

        return route

    async def plan(self, request: PlanRequest) -> dict:
        # LangSmith tracing would upload page content, so it stays off even if the computer has it switched on.
        with tracing_context(enabled=False):
            end = await self.graph.ainvoke({"request": request, "deadline": time.monotonic() + TOTAL_SECONDS, "tried": [], "errors": []})
        if "action" not in end:
            raise end["errors"][0]
        return {"action": end["action"], "model": end["model"]}
