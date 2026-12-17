# Security Specification & Invariants — MyCloud Drive

## 1. Data Invariants
1. **Strict Private Ownership**: Every user profile, connected device, folder, and file belongs exclusively to a single verified user (`request.auth.uid == userId` and `request.auth.token.email_verified == true`). Cross-user reads, listings, or mutations are unconditionally denied.
2. **Quota & Plan Integrity**: A user profile may only hold plan `'free'` (`storageLimitBytes == 524288000`, 500 MB) or `'premium'` (`storageLimitBytes == 2147483648`, 2 GB). `usedBytes` must remain `>= 0` and `<= storageLimitBytes`. Backend upload routes independently enforce these exact limits against physical stored bytes.
3. **Referential & Key Integrity**: Folders with a non-null `parentId` and files with a non-null `folderId` must reference an existing folder owned by the same user. `id`, `ownerId`, `uid`, `storageKey`, `sizeBytes`, and `createdAt` are immutable after creation.
4. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps must equal `request.time`.
5. **Action-Scoped Updates**: Every update operation must pass full schema validation (`isValid*`) and strictly restrict modified fields via `affectedKeys().hasOnly(...)`.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Identity Spoofing on Profile**: User A creates `/users/userB` with `uid: "userB"`.
2. **Unverified Email Bypass**: User with `email_verified: false` attempts to write `/users/{uid}/files/{fileId}`.
3. **Arbitrary Plan Limit Tampering**: User sets `plan: "free"` with `storageLimitBytes: 999999999999`.
4. **Used Bytes Overflow**: User updates `usedBytes` to exceed `storageLimitBytes` or sets negative `usedBytes: -100`.
5. **Shadow / Ghost Field Injection**: User creates file payload with extra field `isAdmin: true`.
6. **Cross-User File Creation**: User A writes `/users/userA/files/{fileId}` with `ownerId: "userB"`.
7. **Orphaned Subfolder Poisoning**: User creates folder with `parentId: "nonexistent_folder_999"`.
8. **Immutable Field Mutation**: User updates file's `sizeBytes` or `storageKey` after creation.
9. **Client-Forged Timestamp**: User creates file with `createdAt` set to a backdated client timestamp instead of `request.time`.
10. **ID Poisoning**: User writes `/users/{uid}/files/../../admin$bad` with invalid characters or >128 char ID.
11. **PII / Profile Enumeration**: Authenticated User A executes a `list` query on `/users` to scrape emails.
12. **Resource Exhaustion String**: User sets file `name` to a 5,000-character string or `mimeType` to 1,000 characters.
