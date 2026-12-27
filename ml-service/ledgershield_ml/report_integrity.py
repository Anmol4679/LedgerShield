"""Canonical serialization for the LedgerShield v1 synthetic assessment report."""

import hashlib
import json
import re
from datetime import datetime


TERMS = (
    "paymentId", "creationTransactionId", "createdAt", "senderAccountId",
    "receiverAccountId", "senderMSP", "receiverMSP", "amountPaise", "currency",
)
ORGS = ("Org1MSP", "Org2MSP")
IDENTIFIER = r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}"
SYNTHETIC_ID = r"syn-[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?"
HEX = r"[0-9a-f]{64}"


def fields(value, required):
    if not isinstance(value, dict) or value.keys() != set(required):
        raise ValueError("Unexpected report fields")
    return value


def text_pattern(value, pattern):
    if not isinstance(value, str) or re.fullmatch(pattern, value) is None:
        raise ValueError("Invalid report value")
    return value


def integer(value, lower, upper):
    if type(value) is not int or not lower <= value <= upper:
        raise ValueError("Invalid report integer")
    return value


def serialize_report(value):
    report = fields(value, (
        "format", "payment", "assessorMSP", "score", "modelVersion", "modelDigest",
        "featureSchemaVersion", "cutoff", "explanation",
    ))
    payment = fields(report["payment"], TERMS)
    cutoff = fields(report["cutoff"], ("blockNumber", "transactionPosition"))
    explanation = fields(report["explanation"], ("method", "features"))
    if report["format"] != "ledgershield-report-v1" or payment["currency"] != "INR":
        raise ValueError("Unknown format or currency")
    if any(value not in ORGS for value in (report["assessorMSP"], payment["senderMSP"], payment["receiverMSP"])):
        raise ValueError("Unknown organization")

    for key in ("paymentId", "senderAccountId", "receiverAccountId"):
        text_pattern(payment[key], SYNTHETIC_ID)
    text_pattern(payment["creationTransactionId"], HEX)
    datetime.fromisoformat(text_pattern(payment["createdAt"], r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{9}Z"))
    integer(int(text_pattern(payment["amountPaise"], r"[1-9][0-9]{0,15}")), 1, 10**15)
    integer(report["score"], 0, 10000)
    for key in ("modelVersion", "featureSchemaVersion"):
        text_pattern(report[key], IDENTIFIER)
    text_pattern(report["modelDigest"], HEX)
    integer(int(text_pattern(cutoff["blockNumber"], r"0|[1-9][0-9]{0,18}")), 0, 2**63 - 1)
    integer(cutoff["transactionPosition"], 0, 2**31 - 1)
    text_pattern(explanation["method"], IDENTIFIER)

    if not isinstance(explanation["features"], list) or len(explanation["features"]) > 100:
        raise ValueError("Invalid explanations")
    features = []
    for feature in explanation["features"]:
        fields(feature, ("name", "contributionMicros"))
        features.append([
            text_pattern(feature["name"], IDENTIFIER),
            integer(feature["contributionMicros"], -(10**9), 10**9),
        ])
    if len({feature[0] for feature in features}) != len(features):
        raise ValueError("Duplicate explanation feature")
    features.sort()
    return json.dumps([
        report["format"], [payment[key] for key in TERMS], report["assessorMSP"], report["score"],
        report["modelVersion"], report["modelDigest"], report["featureSchemaVersion"],
        [cutoff["blockNumber"], cutoff["transactionPosition"]],
        [explanation["method"], features],
    ], ensure_ascii=True, separators=(",", ":"))


def report_digest(value):
    """Hash the canonical UTF-8 report bytes."""
    return hashlib.sha256(serialize_report(value).encode("utf-8")).hexdigest()
