/**
 * Convex auth configuration: which third-party issuer is allowed to mint the
 * JWTs that `ctx.auth.getUserIdentity()` accepts.
 *
 * The Clerk JWT template named "convex" issues tokens whose `iss` claim is
 * the Clerk domain and whose `application_id` claim is "convex". The domain
 * itself is deployment configuration (`npx convex env set CLERK_JWT_ISSUER_DOMAIN …`,
 * see README) so the same committed file works across dev and prod projects.
 */
const authConfig = {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN,
      applicationID: "convex",
    },
  ],
};

export default authConfig;
