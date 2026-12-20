import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { CrmDeal } from "../types/briefing";
import { createDealMatcher, extractEmailAddress } from "./matchDeals";
import { testDeal } from "./testDeal";

const ids = (deals: CrmDeal[]) => deals.map((deal) => deal.id);

describe("extractEmailAddress", () => {
  for (const [input, expected] of [
    ["Jane Doe <jane@acme.com>", "jane@acme.com"],
    ['"Doe, Jane" <Jane.Doe@Acme.COM>', "jane.doe@acme.com"],
    ["jane@acme.com", "jane@acme.com"],
    [" <jane@acme.com> ", "jane@acme.com"],
    ['"ceo@acme.com" <someone@elsewhere.com>', "someone@elsewhere.com"],
    ["Jane Doe", null],
    ["Jane <not-an-address>", null],
    ["", null]
  ] as const) {
    test(`${JSON.stringify(input)} gives ${expected}`, () => assert.equal(extractEmailAddress(input), expected));
  }
});

describe("matchEmail", () => {
  test("matches a known contact, ignoring case and display name", () => {
    const matcher = createDealMatcher([testDeal({ contacts: [{ name: "Jane", email: "Jane@Acme.com" }] })]);
    assert.deepEqual(ids(matcher.matchEmail({ sender: "J. Doe <JANE@acme.COM>" })), ["1"]);
  });

  test("matches an unknown person at a contact's or company's domain", () => {
    const matcher = createDealMatcher([
      testDeal({ id: "contact-domain", companyDomains: [] }),
      testDeal({ id: "company-domain", contacts: [], companyDomains: ["https://www.Globex.com/about"] })
    ]);
    assert.deepEqual(ids(matcher.matchEmail({ sender: "legal@acme.com" })), ["contact-domain"]);
    assert.deepEqual(ids(matcher.matchEmail({ sender: "legal@globex.com" })), ["company-domain"]);
  });

  test("an exact contact beats other deals at the same domain", () => {
    const matcher = createDealMatcher([
      testDeal({ id: "jane" }),
      testDeal({ id: "bob", contacts: [{ name: "Bob", email: "bob@acme.com" }] })
    ]);
    assert.deepEqual(ids(matcher.matchEmail({ sender: "bob@acme.com" })), ["bob"]);
  });

  test("returns every deal when the sender is ambiguous", () => {
    const matcher = createDealMatcher([testDeal({ id: "a" }), testDeal({ id: "b" })]);
    assert.deepEqual(ids(matcher.matchEmail({ sender: "jane@acme.com" })), ["a", "b"]);
    assert.deepEqual(ids(matcher.matchEmail({ sender: "new@acme.com" })), ["a", "b"]);
  });

  test("free-mail contacts match only by exact address", () => {
    const matcher = createDealMatcher([
      testDeal({ contacts: [{ name: "Sam", email: "sam@gmail.com" }], companyDomains: ["gmail.com"] })
    ]);
    assert.deepEqual(ids(matcher.matchEmail({ sender: "sam@gmail.com" })), ["1"]);
    assert.deepEqual(matcher.matchEmail({ sender: "stranger@gmail.com" }), []);
  });

  test("the rep's own domains never match by domain", () => {
    const deals = [
      testDeal({ contacts: [{ name: "Colleague", email: "ann@seller.com" }], companyDomains: ["seller.com"] })
    ];
    const matcher = createDealMatcher(deals, { internalDomains: [" Seller.com "] });
    assert.deepEqual(matcher.matchEmail({ sender: "boss@seller.com" }), []);
  });

  test("returns nothing for unknown or unreadable senders", () => {
    const matcher = createDealMatcher([testDeal()]);
    assert.deepEqual(matcher.matchEmail({ sender: "x@unrelated.com" }), []);
    assert.deepEqual(matcher.matchEmail({ sender: "jane@notacme.com" }), []);
    assert.deepEqual(matcher.matchEmail({ sender: "Jane Doe" }), []);
    assert.deepEqual(createDealMatcher([]).matchEmail({ sender: "jane@acme.com" }), []);
  });
});

describe("matchEvent", () => {
  const matcher = createDealMatcher(
    [
      testDeal({ id: "acme" }),
      testDeal({
        id: "globex",
        contacts: [
          { name: "Hank", email: "hank@globex.com" },
          { name: "Colleague", email: "ann@seller.com" }
        ],
        companyDomains: ["globex.com"]
      })
    ],
    { internalDomains: ["seller.com"] }
  );

  test("combines the deals of all external attendees without repeats", () => {
    const attendees = ["rep@seller.com", "jane@acme.com", "new@acme.com", "hank@globex.com"];
    assert.deepEqual(ids(matcher.matchEvent({ attendees })), ["acme", "globex"]);
  });

  test("ignores colleagues, even when they are listed as a contact", () => {
    assert.deepEqual(matcher.matchEvent({ attendees: ["rep@seller.com", "ann@seller.com"] }), []);
    assert.deepEqual(matcher.matchEvent({ attendees: [] }), []);
  });
});
