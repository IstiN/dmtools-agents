```mermaid
flowchart TD
    E1["{<br/>summary: Clarify expected behavior when user has no payment method,<br/>priority: High,<br/>description: outputs/questions/question-1.md<br/>}"]
    E2["{<br/>summary: Confirm scope: does this include mobile flows?,<br/>priority: Medium,<br/>description: outputs/questions/question-2.md<br/>}"]
```

Example `outputs/questions/question-1.md` (Jira markup). It starts with Background and ends with the Recommended Answer:

```
*Background*:
* *Spec*: AC 3 says "the user can complete checkout" but does not cover users without a saved payment method.
* *Codebase / Gap*: {{CheckoutService}} throws {{NoPaymentMethodError}} and the UI shows a generic error.

*Question*: What should a user without a payment method see at checkout?

*Options*:
* Option A: Block checkout and show an "Add payment method" form.
* Option B: Let the user continue and ask for payment on the last step.

*Recommended Answer*: Option A. The existing profile page already has the "Add payment method" form, so we reuse it and avoid a new payment step.
```
