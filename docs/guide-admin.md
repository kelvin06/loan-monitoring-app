# Admin guide

The administrator adds lenders and looks after their sign-ins. There is one admin account. You see each lender's totals, never borrower names or loans.

## Sign in the first time

The person who runs the app creates your account and gives you a temporary password ([README](../README.md#the-admin-account)). It works for 7 days.

1. On **Sign in**, leave **Lender code (borrowers only)** empty. Type your **Email** and **Password**, then choose **Sign in**.
2. On **Choose a new password**, fill in **Temporary password**, **New password** and **New password again** (10 to 128 characters).
3. Choose **Save new password**.

Forgot your password? Ask the person who runs the app to reset it.

## The Lenders page

Each lender shows its email, code, **Account** status (**Active** or **Suspended**), **Borrowers**, **Active loans**, **Principal outstanding** and **Overdue amount**. The totals are as of today in Manila. **Unavailable** means that lender's loans could not be calculated. It does not mean zero.

## Add a lender

1. Choose **Add lender** (on an empty list, **Add the first lender**).
2. Fill in **Lender name** and **Email**, then choose **Add lender**.
3. The **Lender added** window shows the **Email**, **Temporary password** and **Lender code**. Use **Copy** and give them to the lender.
4. Choose **Done**. The password cannot be shown again. If it is lost, reset it.

The lender leaves the lender code empty when signing in. Their borrowers type it.

If you close the form with something typed, the app asks **Discard changes?** Choose **Keep editing** or **Discard changes**.

## Edit a lender

Choose **Edit**, change the name or email, then **Save changes**. A new email signs the lender out. They sign in with the new email and the same password.

## Reset a lender's password

1. Choose **Reset password**, then **Reset password** again to confirm.
2. Copy the new temporary password, give it to the lender and choose **Done**.

The old password stops working and the lender is signed out. A lock from too many wrong tries on their login is lifted. The lender can see when the reset was done.

## Suspend or reactivate a lender

- **Suspend**, then **Suspend lender**. The lender is signed out and cannot sign in or change anything. Their borrowers can still sign in and view their loans, and late penalties keep being added.
- **Reactivate**, then **Reactivate lender**. The lender can sign in again.

Lenders are never deleted.

## Your own account

**Change password** and **Sign out** are at the top of the screen. Changing your password signs you out everywhere else.

After 5 wrong passwords a login is locked for 15 minutes. A session lasts 12 hours.
