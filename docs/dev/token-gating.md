# Token Gating

A **gated** unit is a Rated or Nameable unit that only listed agents may put into circulation. A Nameable one works as an auth token: an agreement can authorize an action, or trigger a different event, on holding or receiving it.

## Which units are gated

- A Rated or Nameable unit is gated when a `special_agents.unit_issuers` map, on the global definition or on a lane definition, has an entry for its index. The entry lists the agents who may issue it.
- Whoever defines a unit decides its gating. The global definition decides every unit it defines, and every index its own list names, so a lane cannot gate, or widen who issues, one of those.
- A unit only lanes define is gated by the lanes a spend or RAVE names, and any issuer they list for it may issue it. Leaving its lanes out leaves the unit undefined: a spend of it is refused, and a RAVE's receiver cannot collect it.
- An index no list names is open: anyone may issue it. Monetary and Measurement units are never gated, even when a list names them.

## Issuing

- An issuer issues a gated unit by parking a spend of it to an agreement. Parking a positive amount of a gated unit is refused unless the parking agent is one of its issuers.
- Rated and Nameable units never move in the proposal, commitment and accept flow, only through agreements.

## Passing it on

- Only an issuer can park a gated unit, so a holder who is not one cannot pass it on. Every gated value a RAVE allocates comes from an issuer's parked spend.
- A receiver collects the sum of its allocations. Each positive gated value a receiver collects must equal one parked source's value of that unit: same index, same value. Each parked value funds one receiver's value, so two sources are never summed into one, and one is never split or paid twice.
- A RAVE's author gets no exception, issuer or not: issuing happens at parking.
- A `locked` balance is not a parked source, so a gated unit held in a lock cannot be allocated out of it.

## Setup

1. Declare the unit (e.g. `HFAuth`) as a service unit of the global definition or of a lane. A Nameable unit's dictionary lists the values it may hold; an on or off token needs one entry.
2. List its issuers under its index in that definition's `special_agents.unit_issuers`.
