import admin from 'firebase-admin';

// The server needs its own Firebase credentials (separate from the public
// client config in src/firebase.ts) because it must be able to:
//   1. Verify ID tokens sent by the browser (proves "this really is user X")
//   2. Write to Firestore with admin privileges, bypassing security rules,
//      so a malicious client can never forge its own subscription/usage docs.
//
// Setup:
//   Firebase Console -> Project Settings -> Service Accounts -> Generate new private key
//   Base64-encode the downloaded JSON and put it in .env as:
//     FIREBASE_SERVICE_ACCOUNT_BASE64=<base64 string>
//
//   (Base64 is used instead of a raw JSON env var because multi-line/quoted
//   JSON in .env files is a common source of parsing bugs across shells/hosts.)

let app: admin.app.App | null = null;

function getAdminApp(): admin.app.App {
  if (app) return app;

  const encoded = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (!encoded) {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_BASE64 environment variable is missing. ' +
      'Generate a service account key in Firebase Console > Project Settings > ' +
      'Service Accounts, base64-encode the JSON file, and add it to your .env.'
    );
  }

  const serviceAccount = JSON.parse(Buffer.from(encoded, 'base64').toString('utf-8'));

  app = admin.apps.length
    ? admin.app()
    : admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });

  return app;
}

export function getAdminAuth() {
  return getAdminApp().auth();
}

export function getAdminDb() {
  return getAdminApp().firestore();
}
