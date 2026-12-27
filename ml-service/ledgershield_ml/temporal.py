"""Strict ledger-order feature views over a directed multigraph of settlements."""

from collections.abc import Iterable
from dataclasses import dataclass

import networkx as nx

from .schemas import CandidatePayment, LedgerOrder, Position, SettledEdge, timestamp_ns

BASELINE_SCHEMA = "temporal-transaction-v1"
GRAPH_SCHEMA = "temporal-graph-v1"
DAY_SECONDS = 86_400
SHORT_SECONDS = 600
PATH_FANOUT = 12

BASELINE_FEATURES = (
    "amount_paise", "sender_out_count_24h", "sender_out_volume_paise_24h",
    "receiver_in_volume_paise_24h", "sender_mean_out_paise_24h",
    "sender_previous_out_gap_seconds", "sender_amount_to_mean_24h",
    "sender_has_outgoing_24h", "receiver_has_incoming_24h",
)
GRAPH_FEATURES = BASELINE_FEATURES + (
    "sender_in_neighbors_10m", "sender_out_neighbors_10m",
    "receiver_in_neighbors_10m", "receiver_out_neighbors_10m",
    "sender_cross_bank_neighbors_24h", "sender_temporal_two_hop_sources_10m",
    "receiver_path_to_sender_10m", "sender_received_to_candidate_ratio_10m",
    "sender_previous_in_gap_seconds",
)
FEATURES_BY_SCHEMA = {BASELINE_SCHEMA: BASELINE_FEATURES, GRAPH_SCHEMA: GRAPH_FEATURES}


@dataclass(frozen=True, slots=True)
class Settlement:
    amount: int
    time_ns: int
    order: LedgerOrder
    payment_id: str
    sender_msp: str
    receiver_msp: str


class TemporalGraph:
    def __init__(self):
        self.graph = nx.MultiDiGraph()
        self._payments: set[str] = set()

    def add(self, edge: SettledEdge):
        if edge.status != "SETTLED":
            return
        if edge.paymentId in self._payments:
            raise ValueError("Duplicate historical payment")
        assert edge.settledAt is not None
        settlement = Settlement(int(edge.amountPaise), timestamp_ns(edge.settledAt), edge.order,
                                edge.paymentId, edge.senderMSP, edge.receiverMSP)
        self.graph.add_edge(edge.senderAccountId, edge.receiverAccountId, key=edge.paymentId, settlement=settlement)
        self._payments.add(edge.paymentId)

    @classmethod
    def from_history(cls, history: Iterable[SettledEdge], cutoff: Position, candidate_id: str):
        graph = cls()
        for edge in history:
            if edge.order < cutoff.order and edge.paymentId != candidate_id:
                graph.add(edge)
        return graph


class FeatureView:
    def __init__(self, graph: TemporalGraph, payment: CandidatePayment, cutoff: Position):
        self.graph = graph.graph
        self.candidate = payment
        self.cutoff = cutoff.order
        self.time_ns = timestamp_ns(payment.createdAt)
        self.sender = payment.senderAccountId
        self.receiver = payment.receiverAccountId
        self._incident: dict[tuple[str, bool], list[tuple[str, Settlement]]] = {}

    def recent(self, node: str, incoming: bool, seconds: int):
        key = (node, incoming)
        if key not in self._incident:
            matches = []
            if node in self.graph:
                edges = self.graph.in_edges if incoming else self.graph.out_edges
                matches = [
                    (sender if incoming else receiver, event)
                    for sender, receiver, event in edges(node, data="settlement")
                    if event.order < self.cutoff and event.payment_id != self.candidate.paymentId
                    and 0 <= self.time_ns - event.time_ns <= DAY_SECONDS * 10**9
                ]
            self._incident[key] = matches
        return [(peer, event) for peer, event in self._incident[key]
                if self.time_ns - event.time_ns <= seconds * 10**9]

    def gap(self, incident: list[tuple[str, Settlement]], default: int) -> float:
        if not incident:
            return float(default)
        event = max((event for _, event in incident), key=lambda event: event.order)
        return (self.time_ns - event.time_ns) / 10**9

    def baseline(self) -> dict[str, int | float]:
        outgoing = self.recent(self.sender, False, DAY_SECONDS)
        incoming = self.recent(self.receiver, True, DAY_SECONDS)
        amount = int(self.candidate.amountPaise)
        total = sum(event.amount for _, event in outgoing)
        mean = total / len(outgoing) if outgoing else 0.0
        return dict(zip(BASELINE_FEATURES, (
            amount, len(outgoing), total, sum(event.amount for _, event in incoming), mean,
            self.gap(outgoing, DAY_SECONDS), amount / mean if mean else 0.0,
            int(bool(outgoing)), int(bool(incoming)),
        ), strict=True))

    def nearest(self, node: str, incoming: bool, before: LedgerOrder):
        recent = sorted(self.recent(node, incoming, SHORT_SECONDS), key=lambda pair: pair[1].order, reverse=True)
        distinct = {}
        for peer, event in recent:
            if event.order < before:
                distinct.setdefault(peer, event)
                if len(distinct) == PATH_FANOUT:
                    break
        return distinct.items()

    def path_to_sender(self) -> int:
        visited = {self.receiver}
        frontier = [self.receiver]
        for _ in range(3):
            next_frontier = []
            for node in frontier:
                for neighbor, _ in self.nearest(node, False, self.cutoff):
                    if neighbor == self.sender:
                        return 1
                    if neighbor not in visited:
                        visited.add(neighbor)
                        next_frontier.append(neighbor)
            frontier = next_frontier
            if not frontier:
                break
        return 0

    def graph_features(self) -> dict[str, int | float]:
        sender_in = self.recent(self.sender, True, SHORT_SECONDS)
        distinct = [
            len({neighbor for neighbor, _ in self.recent(node, incoming, SHORT_SECONDS)})
            for node, incoming in ((self.sender, True), (self.sender, False), (self.receiver, True), (self.receiver, False))
        ]
        cross_bank = {
            neighbor
            for direction in (True, False)
            for neighbor, edge in self.recent(self.sender, direction, DAY_SECONDS)
            if edge.sender_msp != edge.receiver_msp
        }
        upstream = {
            source
            for intermediate, leading_edge in self.nearest(self.sender, True, self.cutoff)
            for source, _ in self.nearest(intermediate, True, leading_edge.order)
            if source != self.sender
        }
        return dict(zip(GRAPH_FEATURES[len(BASELINE_FEATURES):], (
            *distinct, len(cross_bank), len(upstream), self.path_to_sender(),
            min(20.0, sum(event.amount for _, event in sender_in) / int(self.candidate.amountPaise)),
            self.gap(sender_in, SHORT_SECONDS),
        ), strict=True))

    def features(self, schema: str) -> dict[str, int | float]:
        result = self.baseline()
        if schema == GRAPH_SCHEMA:
            result.update(self.graph_features())
        elif schema != BASELINE_SCHEMA:
            raise ValueError("Unknown feature schema")
        return result
