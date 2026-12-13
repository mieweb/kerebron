/**
 * Types for OpenID / OAuth
 */

export type OidcConfg =
  & ProtectedResourceMetadata
  & OAuthClientIdMetadataDocument
  & {
    issuer: string;
    discovery_url: string;
  };

/**
 * OAuth 2.0 Protected Resource Metadata
 * RFC 9728
 */

/**
 * Bearer token transmission methods.
 */
export type BearerMethod =
  | 'header'
  | 'body'
  | 'query';

// /.well-known/oauth-protected-resource
export interface ProtectedResourceMetadata {
  /** REQUIRED: HTTPS resource identifier, without fragment. */
  resource: string;

  /** OAuth authorization server issuer identifiers. */
  authorization_servers?: string[];

  /** Resource server JWK Set URL. */
  jwks_uri?: string;

  /** OAuth scopes supported by this resource. */
  scopes_supported?: string[];

  /** Supported bearer token transmission methods. */
  bearer_methods_supported?: BearerMethod[];

  /** JWS algorithms supported for signing resource responses. */
  resource_signing_alg_values_supported?: string[];

  /** Human-readable resource name. */
  resource_name?: string;

  /** Developer documentation URL. */
  resource_documentation?: string;

  /** Resource usage policy URL. */
  resource_policy_uri?: string;

  /** Terms of service URL. */
  resource_tos_uri?: string;

  /** Support for mutual-TLS-bound access tokens. */
  tls_client_certificate_bound_access_tokens?: boolean;

  /** Supported authorization_details type values. */
  authorization_details_types_supported?: string[];

  /** Supported DPoP proof signing algorithms. */
  dpop_signing_alg_values_supported?: string[];

  /** Whether DPoP-bound access tokens are mandatory. */
  dpop_bound_access_tokens_required?: boolean;

  /** Signed metadata JWT. */
  signed_metadata?: string;

  /** Internationalized metadata extensions. */
  [key: `resource_name#${string}`]: string | undefined;
  [key: `resource_documentation#${string}`]: string | undefined;
  [key: `resource_policy_uri#${string}`]: string | undefined;
  [key: `resource_tos_uri#${string}`]: string | undefined;

  /** Allow additional registered or custom extensions. */
  // [extension: string]: unknown;
}

// RFC 8414
export interface AuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint?: string;
  userinfo_endpoint?: string;
  jwks_uri?: string;
}

/**
 * OAuth Client ID Metadata Document (CIMD)
 *
 * Based on:
 * draft-ietf-oauth-client-id-metadata-document-03
 * https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/
 */

export interface OAuthClientIdMetadataDocument {
  /**
   * REQUIRED.
   * Must exactly match the Client Identifier URL.
   */
  client_id: string;

  /** Human-readable name of the client. */
  client_name?: string;

  /** URL of the client's homepage. */
  client_uri?: string;

  /** URL of the client's logo. */
  logo_uri?: string;

  /** URL of the client's privacy policy. */
  policy_uri?: string;

  /** URL of the client's terms of service. */
  tos_uri?: string;

  /** URLs to which the authorization server may redirect the user. */
  redirect_uris?: string[];

  /** OAuth grant types supported by the client. */
  grant_types?: string[];

  /** OAuth response types supported by the client. */
  response_types?: string[];

  /** OAuth scopes requested by the client. */
  scope?: string;

  /** Preferred authorization endpoint authentication method. */
  token_endpoint_auth_method?: string;

  /**
   * Authentication methods supported by the client.
   * Recommended by CIMD draft -03.
   */
  token_endpoint_auth_methods_supported?: string[];

  /** Public JSON Web Key Set. */
  jwks?: JsonWebKeySet;

  /** URL of the client's public JSON Web Key Set. */
  jwks_uri?: string;

  /** Software statement issued by a trusted authority. */
  software_statement?: string;

  /** Contacts for the client registration. */
  contacts?: string[];

  /** Client software identifier. */
  software_id?: string;

  /** Client software version. */
  software_version?: string;

  /** Additional OAuth or extension metadata properties. */
  // [key: string]: unknown;
}

export interface JsonWebKeySet {
  keys: JsonWebKey[];
}

export interface JsonWebKey {
  kty: string;
  use?: string;
  key_ops?: string[];
  alg?: string;
  kid?: string;

  /** RSA key parameters */
  n?: string;
  e?: string;

  /** Elliptic curve parameters */
  crv?: string;
  x?: string;
  y?: string;

  /** Key type-specific public parameters */
  [key: string]: unknown;
}

/**
 * OpenID Connect ID token claims.
 * https://openid.net/specs/openid-connect-core-1_0.html#IDToken
 */
export interface Claims {
  /** Subject - REQUIRED in ID tokens, present in access tokens. */
  sub?: string;
  azp?: string;
  iss: string;
  aud: string | string[];
  exp: number;
  iat: number;
  nbf?: number;
  /** Absent when the IdP does not support the nonce claim (e.g. GitHub). */
  nonce?: string;
  /** Standard OIDC profile claims, when the token carries them. */
  email?: string;
  name?: string;
}

/**
 * OpenID Connect Discovery metadata.
 * https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderMetadata
 */
export interface Metadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

/** PKCE transaction state persisted between login and callback. */
export interface OidcTransaction {
  verifier: string;
  nonce: string;
  state: string;
}

// RFC 6749 §5.1
export interface TokenResponse {
  /** REQUIRED. Access token string. */
  access_token: string;
  /** REQUIRED. Token type, e.g. 'Bearer'. */
  token_type: string;
  /** RECOMMENDED. Lifetime in seconds. */
  expires_in?: number;
  /** OPTIONAL. Refresh token. */
  refresh_token?: string;
  /** OPTIONAL. OpenID Connect ID token. */
  id_token?: string;
  /** OPTIONAL. Same scope as request, or subset. */
  scope?: string;
  /** Extension params. */
  [key: string]: unknown;
}
