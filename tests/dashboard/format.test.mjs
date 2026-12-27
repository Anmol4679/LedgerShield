import { test } from "node:test";
import assert from "node:assert/strict";
import { canReview, rupees, toPaise } from "../../frontend/src/format.ts";

test("paise conversion preserves precision and accepts the ledger cap",()=>{
  assert.equal(toPaise("200.10"),"20010");
  assert.equal(toPaise("0.01"),"1");
  assert.equal(toPaise("0",true),"0");
  assert.equal(toPaise("10000000000000.00"),"1000000000000000");
});

test("payment validation rejects zero, excessive precision, exponent and over-cap amounts",()=>{
  for(const value of ["0","0.001","-1","1e2","10000000000000.01","1,000.00",""]) assert.throws(()=>toPaise(value));
});

test("INR formatting uses Indian grouping without floating-point arithmetic",()=>{
  assert.equal(rupees("123456789012345"),"₹12,34,56,78,90,123.45");
  assert.equal(rupees("1"),"₹0.01");
});

test("only a reviewer can review a hold, once per bank in the visible state",()=>{
  assert.equal(canReview("reviewer","HOLD",false),true);
  for(const state of ["SETTLED","REJECTED","AWAITING_ASSESSMENTS"])assert.equal(canReview("reviewer",state,false),false);
  assert.equal(canReview("reviewer","HOLD",true),false);
  assert.equal(canReview("payment-operator","HOLD",false),false);
});
