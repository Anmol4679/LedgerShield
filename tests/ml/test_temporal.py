import unittest

from ledgershield_ml.experiment import extract_panel
from ledgershield_ml.schemas import CandidatePayment, Position, SettledEdge
from ledgershield_ml.temporal import BASELINE_FEATURES, GRAPH_FEATURES, GRAPH_SCHEMA, FeatureView, TemporalGraph

TIME = "2025-01-01T12:00:00.000000000Z"


def candidate(sender="a", receiver="b"):
    return CandidatePayment(
        paymentId="syn-candidate", senderAccountId=f"syn-{sender}", receiverAccountId=f"syn-{receiver}",
        senderMSP="Org1MSP", receiverMSP="Org2MSP", amountPaise="1000", currency="INR",
        creationTransactionId="1" * 64, createdAt=TIME,
    )


def at(position, block=3):
    return Position(blockNumber=str(block), transactionPosition=position)


def edge(name, sender, receiver, position, amount=1000, *, status="SETTLED", time=TIME, block=3):
    return SettledEdge(
        paymentId=f"syn-{name}", senderAccountId=f"syn-{sender}", receiverAccountId=f"syn-{receiver}",
        senderMSP="Org1MSP", receiverMSP="Org2MSP", amountPaise=str(amount), settledAt=time,
        blockNumber=str(block), transactionPosition=position, status=status,
    )


class TemporalFeatureTests(unittest.TestCase):
    def features(self, edges, payment=None, cutoff=None):
        payment = payment or candidate()
        cutoff = cutoff or at(6)
        graph = TemporalGraph.from_history(edges, cutoff, payment.paymentId)
        return FeatureView(graph, payment, cutoff).features(GRAPH_SCHEMA)

    def test_parallel_edges_are_distinct_and_supply_exact_directional_volumes(self):
        edges = [edge("first", "a", "b", 1, 1100), edge("second", "a", "b", 2, 1300),
                 edge("third", "c", "b", 3, 2000), edge("fourth", "c", "a", 4, 950)]
        graph = TemporalGraph.from_history(edges, at(6), "syn-candidate")
        self.assertEqual(graph.graph.number_of_edges("syn-a", "syn-b"), 2)
        self.assertEqual(graph.graph["syn-a"]["syn-b"]["syn-second"]["settlement"].order, (3, 2))
        result = FeatureView(graph, candidate(), at(6)).features(GRAPH_SCHEMA)
        self.assertEqual(result["sender_out_count_24h"], 2)
        self.assertEqual(result["sender_out_volume_paise_24h"], 2400)
        self.assertEqual(result["receiver_in_volume_paise_24h"], 4400)
        self.assertEqual(result["sender_mean_out_paise_24h"], 1200)
        self.assertEqual(result["sender_out_neighbors_10m"], 1)
        self.assertEqual(result["receiver_in_neighbors_10m"], 2)
        self.assertEqual(result["sender_cross_bank_neighbors_24h"], 2)
        self.assertEqual(result["sender_received_to_candidate_ratio_10m"], 0.95)

    def test_cycle_is_hypothetical_and_limited_to_three_hops(self):
        valid = [edge("one", "b", "x", 1), edge("two", "x", "y", 2), edge("three", "y", "a", 3)]
        graph = TemporalGraph.from_history(valid, at(6), "syn-candidate")
        self.assertEqual(FeatureView(graph, candidate(), at(6)).graph_features()["receiver_path_to_sender_10m"], 1)
        self.assertEqual(graph.graph.number_of_edges(), 3)
        self.assertFalse(graph.graph.has_edge("syn-a", "syn-b"))
        too_long = [*valid[:2], edge("longer", "y", "z", 4), edge("end", "z", "a", 5)]
        self.assertEqual(self.features(too_long)["receiver_path_to_sender_10m"], 0)

    def test_two_hop_incoming_sources_follow_ledger_order_even_at_identical_times(self):
        rows = [edge("early", "x", "c", 1), edge("lead", "c", "a", 3),
                edge("late", "y", "c", 4), edge("duplicate-source", "x", "c", 2)]
        self.assertEqual(self.features(rows)["sender_temporal_two_hop_sources_10m"], 1)
        self.assertEqual(self.features(rows[1:3])["sender_temporal_two_hop_sources_10m"], 0)

    def test_new_accounts_set_explicit_defaults(self):
        result = self.features([])
        self.assertEqual(tuple(result), GRAPH_FEATURES)
        self.assertEqual(tuple(result)[:len(BASELINE_FEATURES)], BASELINE_FEATURES)
        self.assertEqual(result["sender_previous_out_gap_seconds"], 86400)
        self.assertEqual(result["sender_previous_in_gap_seconds"], 600)
        self.assertEqual(result["sender_amount_to_mean_24h"], 0)
        self.assertEqual(result["sender_has_outgoing_24h"], 0)

    def test_nonsettled_edges_never_enter_graph(self):
        rows = [edge(f"e{position}", "a", "b", position, status=status)
                for position, status in enumerate(("HOLD", "REJECTED", "AWAITING_ASSESSMENTS"))]
        self.assertEqual(self.features(rows), self.features([]))

    def test_future_data_leakage_regression_for_replay_and_live_view(self):
        eligible = edge("eligible", "a", "c", 3, 1)
        at_cutoff = edge("same-position", "b", "a", 6, 999)
        later = edge("later-backdated", "a", "b", 1, 100_000,
                     block=4, time="2025-01-01T11:59:59.000000000Z")
        self_edge = edge("candidate", "a", "b", 4, 900_000)
        future_time = edge("forward-dated", "b", "a", 2, 999, time="2025-01-01T12:00:01.000000000Z")
        cases = [(candidate(), at(6), 0)]
        for history in ([eligible], [eligible, at_cutoff, later, self_edge, future_time]):
            columns, _, _ = extract_panel(cases, sorted(history, key=lambda row: row.order))
            self.assertEqual(columns.iloc[0].to_dict(), self.features([eligible]))
            self.assertEqual(self.features(history), self.features([eligible]))
        self.assertEqual(self.features([eligible])["sender_previous_out_gap_seconds"], 0)
