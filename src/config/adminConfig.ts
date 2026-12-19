const DEFAULT_ADMIN_EMAILS = [
  'pusistijenot@gmail.com',
  'vajopyrto@gmail.com',
  'pusistije@gmail.com',
];

function parseExtraAdminEmails(): string[] {
  const rawList: string[] = [];

  try {
    const viteVal = (import.meta as any)?.env?.VITE_EXTRA_ADMIN_EMAILS;
    if (typeof viteVal === 'string' && viteVal.trim()) {
      rawList.push(viteVal);
    }
  } catch {
    // Ignore when running outside Vite
  }

  try {
    if (typeof process !== 'undefined' && process.env) {
      if (process.env.EXTRA_ADMIN_EMAILS) rawList.push(process.env.EXTRA_ADMIN_EMAILS);
      if (process.env.VITE_EXTRA_ADMIN_EMAILS) rawList.push(process.env.VITE_EXTRA_ADMIN_EMAILS);
    }
  } catch {
    // Ignore in browser
  }

  return rawList
    .flatMap((entry) => entry.split(/[,;\s]+/))
    .map((e) => e.trim().toLowerCase())
    .filter((e) => isValidEmailAddress(e));
}

export function isValidEmailAddress(value: string): boolean {
  const clean = value.trim().toLowerCase();
  return /^[^\s@"'\\]+@[^\s@"'\\]+\.[^\s@"'\\]{2,}$/.test(clean) && clean.length <= 160;
}

export const ADMIN_EMAILS: string[] = Array.from(
  new Set([...DEFAULT_ADMIN_EMAILS, ...parseExtraAdminEmails()])
);

export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email.trim().toLowerCase());
}

export function getPrimaryAdminEmail(): string {
  return ADMIN_EMAILS[0] || 'vajopyrto@gmail.com';
}

export function formatAdminEmailsLabel(): string {
  return ADMIN_EMAILS.join(' або ');
}

export function getRecommendedAuthorizedDomains(): string[] {
  const domains = new Set<string>([
    'ais-dev-3yv36c5wfrng3dvcdllh7e-82483490955.europe-west3.run.app',
    'ais-pre-3yv36c5wfrng3dvcdllh7e-82483490955.europe-west3.run.app',
  ]);

  if (typeof window !== 'undefined' && window.location?.hostname) {
    const host = window.location.hostname.trim();
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      domains.add(host);
    }
  }

  return Array.from(domains);
}

/**
 * Generates production-ready Cloud Firestore security rules for a newly created
 * Firebase project, including both the new second admin email and existing admins.
 * Allows verified admins to restore historical orders & reviews during migration.
 */
export function generateFirestoreRulesForAdmins(extraAdminEmail?: string): string {
  const emailList = [...ADMIN_EMAILS];
  const candidate = (extraAdminEmail || '').trim().toLowerCase();
  if (candidate && isValidEmailAddress(candidate) && !emailList.includes(candidate)) {
    emailList.unshift(candidate);
  }

  const adminChecks = emailList
    .map((email) => `         (request.auth.token.email == "${email}" && request.auth.token.email_verified == true)`)
    .join(' ||\n');

  return `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isAuthenticated() {
      return request.auth != null;
    }

    function isAdmin() {
      return isAuthenticated() &&
        (
${adminChecks} ||
         (exists(/databases/$(database)/documents/users/$(request.auth.uid)) &&
          get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'admin')
        );
    }

    function isOwner(userId) {
      return isAuthenticated() && request.auth.uid == userId;
    }

    function isValidId(id) {
      return id is string && id.size() > 0 && id.size() <= 128 && id.matches('^[a-zA-Z0-9_\\\\-]+$');
    }

    function isValidProduct(data) {
      return data.name is string && data.name.size() > 0 && data.name.size() < 200 &&
             data.price is number && data.price >= 0 &&
             data.type in ['auto', 'plumbing'] &&
             (!('brand' in data) || (data.brand is string && data.brand.size() < 100)) &&
             (!('category' in data) || (data.category is string && data.category.size() < 100)) &&
             !('purchase_price' in data) &&
             !('purchasePrice' in data) &&
             !('warehouse_location' in data) &&
             !('warehouseLocation' in data);
    }

    function isValidProductInternal(data, productId) {
      return data.keys().hasAll(['productId']) &&
             data.keys().hasOnly(['productId', 'purchase_price', 'warehouse_location', 'updated_at']) &&
             data.productId is string && data.productId == productId &&
             (!('purchase_price' in data) || data.purchase_price == null || (data.purchase_price is number && data.purchase_price >= 0)) &&
             (!('warehouse_location' in data) || (data.warehouse_location is string && data.warehouse_location.size() <= 200));
    }

    function isValidOrder(data) {
      return data.items is string && data.items.size() > 0 && data.items.size() < 20000 &&
             data.total_price is number && data.total_price >= 0 &&
             data.phone is string && data.phone.size() >= 7 && data.phone.size() <= 30 &&
             data.delivery_address is string && data.delivery_address.size() > 0 && data.delivery_address.size() < 2000 &&
             data.status == "pending" &&
             data.created_at == request.time;
    }

    function isValidReview(data) {
      return data.productId is string && data.productId.size() > 0 &&
             data.userId is string && data.userId == request.auth.uid &&
             data.rating is number && data.rating >= 1 && data.rating <= 5 &&
             data.comment is string && data.comment.size() > 0 && data.comment.size() < 2000;
    }

    function isValidBlogPost(data) {
      return data.title is string && data.title.size() > 0 && data.title.size() < 500 &&
             data.content is string && data.content.size() > 0 && data.content.size() < 50000 &&
             data.author is string && data.author.size() > 0 && data.author.size() < 100;
    }

    match /products/{productId} {
      allow read: if true;
      allow create, update: if isAdmin() && isValidProduct(request.resource.data);
      allow delete: if isAdmin();
    }

    match /product_internal/{productId} {
      allow get: if isAdmin() && isValidId(productId);
      allow list: if isAdmin();
      allow create, update: if isAdmin() && isValidId(productId) && isValidProductInternal(request.resource.data, productId);
      allow delete: if isAdmin() && isValidId(productId);
    }

    match /orders/{orderId} {
      allow get: if true;
      allow list: if isAdmin() || (isAuthenticated() && resource.data.user_id == request.auth.uid);
      allow create: if isAdmin() || (isValidOrder(request.resource.data) &&
                      (request.resource.data.get('user_id', null) == (request.auth == null ? null : request.auth.uid)));
      allow update, delete: if isAdmin();
    }

    match /reviews/{reviewId} {
      allow read: if true;
      allow create: if isAdmin() || (isAuthenticated() && isValidReview(request.resource.data));
      allow update, delete: if isAdmin();
    }

    match /blog/{postId} {
      allow read: if true;
      allow write: if isAdmin() && isValidBlogPost(request.resource.data);
    }

    match /user_profiles/{userId} {
      allow read, write: if isOwner(userId) || isAdmin();
    }

    match /settings/{docId} {
      allow read: if true;
      allow write: if isAdmin();
    }

    match /users/{userId} {
      allow read: if isOwner(userId) || isAdmin();
      allow create, update: if isAdmin();
    }

    match /content/{contentId} {
      allow read: if true;
      allow write: if isAdmin();
    }

    match /test/connection {
      allow read: if true;
    }

    match /chats/{chatId} {
      allow get: if true;
      allow list: if isAdmin();
      allow create, update: if isAdmin() ||
        (request.resource.data.customerName is string &&
         request.resource.data.customerName.size() > 0 &&
         request.resource.data.customerName.size() <= 120);
      allow delete: if isAdmin();

      match /messages/{messageId} {
        allow get, list: if true;
        allow create: if isAdmin() ||
          (request.resource.data.text is string &&
           request.resource.data.text.size() > 0 &&
           request.resource.data.text.size() <= 4000 &&
           request.resource.data.senderType == 'customer');
        allow update, delete: if isAdmin();
      }
    }
  }
}
`;
}
