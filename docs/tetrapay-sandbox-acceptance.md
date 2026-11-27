# Official TetraPay Sandbox acceptance

Use a test Nexa installation and a TetraPay gateway registered for its test bot. Run these
checks with the Sandbox host `https://api.sandbox.tetra98.com/api/v1`. Do not make a real payment.

1. In TetraPay's gateway settings, keep Sandbox disabled for the first test. In Nexa's admin,
   open **روش‌های پرداخت → درگاه تتراپی** with an administrator who has
   `payments.gateways.view` and `payments.gateways.edit`. Store the gateway key and webhook
   secret using the existing credential form. Confirm that the default mode is **اصلی**.
2. Select **آزمایشی (Sandbox)** and confirm **ذخیره**. Check the Persian warning and the
   Sandbox badge. A customer must no longer be offered a new live TetraPay payment. An
   operator with view permission alone must be unable to change the mode or create a test.
3. Select the registered test bot, a rial amount and a test scenario. Click
   **ساخت لینک آزمایشی**. With Sandbox still disabled at TetraPay, expect
   `SANDBOX_DISABLED` and zero attempts on the Production base URL. Enable it in TetraPay.
   Enable **ارسال نشانی وب‌هوک هنگام ساخت هر لینک** in Nexa to test the distinct Sandbox
   destination, or configure TetraPay to post to the Sandbox URL displayed by Nexa.
4. Make separate links for wallet top-up, purchase and renewal. Open the official provider
   page and test both online and card-to-card success. Confirm the expected rial amount,
   method, actual receipt, split fees and net. The provider should return to the selected
   bot over HTTPS. Use **بررسی نهایی پرداخت** in the Nexa console to see the authoritative
   result, or wait for worker reconciliation. A wallet test shows a test-credit amount.
   A full purchase or renewal shows that the payment meets the test service amount.
5. Test pending, unsuccessful, cancellation and expiration on separate links. Pending
   stays open, unsuccessful and cancellation return to `created`, and an expired link
   closes. Use **استعلام وضعیت** to read a result without moving the recorded test
   attempt, then **بررسی نهایی پرداخت** to record it.
6. On an explicit Sandbox test, turn on automatic partial acceptance for that link and
   choose the accepted-partial simulator scenario. Verify the recalculated payer and
   merchant fees and the received amount. A partial wallet test reflects its principal.
   Partial purchase and renewal tests must not qualify for delivery. Where the provider
   presents a pending underpayment, confirm the shortfall and decision deadline, then
   test the manual accept and reject actions on separate links.
7. Verify a provider-delivered signed Sandbox event carries both `X-TetraPay-Sandbox: true`
   and signed `sandbox: true`. On the test installation, deliver an identical event again
   and allow worker verification to overlap an operator's verification. The ledger remains
   untouched. Confirm that a wrong amount, unknown tenant, conflicting event IDs,
   invalid signature, stale timestamp and a marker sent to the wrong environment do
   not trigger work.
8. With active Sandbox links, switch the configuration to **اصلی**. Verify those existing
   test links still use Sandbox. Existing Production attempts must always use the
   Production host. Restart the test worker and confirm pending checks resume. On a
   retained test token, check the provider's 404 after its 12-hour retention ends and
   confirm Nexa shows the end of retention without falling back to Production.
9. Compare the production payment, wallet, order, service, commission, referral, cashback
   and cash-report records before and after the Sandbox trials. Each must show no test
   effects. This console exercises provider payment and the test entitlement decision.
   It does not create a customer order, add wallet entries or call a live provisioner.
