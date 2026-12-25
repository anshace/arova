# Approval binding upgrade

Approval and new tool-call audit digests now use a versioned `v2:<sha256-hex>` format over recursively canonical JSON. Every nested key/value is included, object keys are sorted, arrays preserve order, and primitive values are not coerced. Non-JSON input refuses without logging its contents.

Earlier unversioned digests used an array replacer that did not preserve arbitrary nested keys. They cannot establish an exact argument binding and are not accepted as approval tokens. Pending, unexpired legacy requests are no longer actionable or counted in the board's pending total; ask the seat to raise a fresh approval. Existing approved, rejected, consumed and expired history is left intact. No approval or audit rows are rewritten on startup or read.

The current approval producer binds the stored title and detail to the `model_action` target. The decision path re-verifies this binding inside the locked database transaction and requires a current-format digest, a pending unconsumed row and a future expiry at the actual update statement. Neither approval nor rejection executes an external action. Old audit-only tool-call digest rows remain historical evidence, not proof of a current approval.
