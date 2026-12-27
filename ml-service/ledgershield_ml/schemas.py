"""Wire types shared by the replay, inference and backend settled-edge adapter."""

import calendar
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .report_integrity import HEX, SYNTHETIC_ID

AccountId = Annotated[str, StringConstraints(pattern=f"^{SYNTHETIC_ID}$")]
Digest = Annotated[str, StringConstraints(pattern=f"^{HEX}$")]
Paise = Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]{0,15}$")]
BlockNumber = Annotated[str, StringConstraints(pattern=r"^(0|[1-9][0-9]{0,18})$")]
TransactionPosition = Annotated[int, Field(ge=0, le=2**31 - 1)]
Timestamp = Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$")]
ReportTimestamp = Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}Z$")]
Organization = Literal["Org1MSP", "Org2MSP"]
LedgerOrder = tuple[int, int]


def timestamp_ns(value: str) -> int:
    whole, _, fraction = value[:-1].partition(".")
    seconds = calendar.timegm(datetime.fromisoformat(whole).timetuple())
    return seconds * 10**9 + int(fraction.ljust(9, "0"))


class WireModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class Position(WireModel):
    blockNumber: BlockNumber
    transactionPosition: TransactionPosition

    @field_validator("blockNumber")
    @classmethod
    def bounded_block(cls, value: str) -> str:
        if int(value) > 2**63 - 1:
            raise ValueError("Block number exceeds the signed ledger range")
        return value

    @property
    def order(self) -> LedgerOrder:
        return int(self.blockNumber), self.transactionPosition


class PaymentEndpoints(WireModel):
    paymentId: AccountId
    senderAccountId: AccountId
    receiverAccountId: AccountId
    senderMSP: Organization
    receiverMSP: Organization
    amountPaise: Paise

    @field_validator("amountPaise")
    @classmethod
    def bounded_amount(cls, value: str) -> str:
        if int(value) > 10**15:
            raise ValueError("Amount exceeds the contract limit")
        return value

    @model_validator(mode="after")
    def distinct_accounts(self):
        if self.senderAccountId == self.receiverAccountId:
            raise ValueError("Payment endpoints must differ")
        return self


class CandidatePayment(PaymentEndpoints):
    creationTransactionId: Digest
    createdAt: ReportTimestamp
    currency: Literal["INR"]

    @field_validator("createdAt")
    @classmethod
    def valid_time(cls, value: str) -> str:
        timestamp_ns(value)
        return value


class SettledEdge(PaymentEndpoints, Position):
    settledAt: Timestamp | None = None
    status: Literal["SETTLED", "HOLD", "AWAITING_ASSESSMENTS", "REJECTED"] = "SETTLED"

    @model_validator(mode="after")
    def valid_settlement(self):
        if self.status == "SETTLED" and self.settledAt is None:
            raise ValueError("Settled edges require a settlement timestamp")
        if self.settledAt is not None:
            timestamp_ns(self.settledAt)
        return self


class AssessmentRequest(WireModel):
    payment: CandidatePayment
    reservationPosition: Position
    history: Annotated[list[SettledEdge], Field(max_length=5_000)]

    @field_validator("history")
    @classmethod
    def unique_events(cls, edges: list[SettledEdge]) -> list[SettledEdge]:
        if len({edge.paymentId for edge in edges}) != len(edges):
            raise ValueError("Historical payment IDs must be unique")
        orders = [edge.order for edge in edges if edge.status == "SETTLED"]
        if len(set(orders)) != len(orders):
            raise ValueError("Settlement ledger positions must be unique")
        return edges
