use super::*;
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;

pub struct Stripe {
    key: String,
    webhook_secret: String,
    price: String,
    client: reqwest::Client,
}

impl Stripe {
    pub fn from_env() -> std::result::Result<Self, Box<dyn std::error::Error>> {
        let key = env::var("STRIPE_SECRET_KEY")?;
        let webhook_secret = env::var("STRIPE_WEBHOOK_SECRET")?;
        let price = env::var("STRIPE_PRICE_ID")?;
        if !key.starts_with("sk_")
            || !webhook_secret.starts_with("whsec_")
            || !price.starts_with("price_")
        {
            return Err("Invalid Stripe configuration".into());
        }
        Ok(Self {
            key,
            webhook_secret,
            price,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(12))
                .build()?,
        })
    }

    async fn request(
        &self,
        path: &str,
        fields: &[(&str, &str)],
        idempotency: Option<&str>,
    ) -> Result<Value> {
        let url = format!("https://api.stripe.com/v1/{path}");
        let mut request = if fields.is_empty() {
            self.client.get(url)
        } else {
            self.client.post(url).form(fields)
        };
        if let Some(key) = idempotency {
            request = request.header("Idempotency-Key", key);
        }
        request
            .bearer_auth(&self.key)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|error| {
                eprintln!("Stripe request failed: {:?}", error.status());
                Error::unavailable("Stripe is temporarily unavailable")
            })?
            .json()
            .await
            .map_err(|_| Error::unavailable("Stripe response was invalid"))
    }

    fn verify(&self, signature: &str, body: &[u8]) -> Result<()> {
        let invalid = || Error::invalid("Invalid Stripe signature");
        let timestamp = signature
            .split(',')
            .find_map(|part| part.strip_prefix("t="))
            .ok_or_else(invalid)?;
        let seconds: i64 = timestamp.parse().map_err(|_| invalid())?;
        if seconds.abs_diff(now()) > 300 {
            return Err(invalid());
        }
        let mut mac =
            Hmac::<Sha256>::new_from_slice(self.webhook_secret.as_bytes()).expect("valid HMAC key");
        mac.update(timestamp.as_bytes());
        mac.update(b".");
        mac.update(body);
        let verified = signature
            .split(',')
            .filter_map(|part| part.strip_prefix("v1="))
            .filter_map(|digest| hex::decode(digest).ok())
            .any(|digest| mac.clone().verify_slice(&digest).is_ok());
        if !verified {
            return Err(invalid());
        }
        Ok(())
    }
}

fn stripe(app: &App) -> Result<&Stripe> {
    app.0.stripe.as_ref().ok_or(Error(
        StatusCode::CONFLICT,
        "Stripe is disabled in demo mode",
    ))
}

fn required<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .ok_or(Error::unavailable("Stripe response was incomplete"))
}

pub async fn checkout(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>> {
    let stripe = stripe(&app)?;
    let _guard = app.0.billing_lock.lock().await;
    let user = auth::user(&app, &headers).await?;
    let (customer, session): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT stripe_customer,checkout FROM users WHERE id=$1")
            .bind(&user.id)
            .fetch_one(app.db())
            .await?;
    let customer = match customer {
        Some(id) => id,
        None => {
            let result = stripe
                .request(
                    "customers",
                    &[("email", &user.email), ("metadata[account]", &user.id)],
                    Some(&format!("customer-{}", user.id)),
                )
                .await?;
            let id = required(&result, "id")?.to_owned();
            sqlx::query("UPDATE users SET stripe_customer=$1 WHERE id=$2")
                .bind(&id)
                .bind(&user.id)
                .execute(app.db())
                .await?;
            id
        }
    };
    let status = refresh(&app, stripe, &customer).await?;
    if status.managed {
        return Err(Error(
            StatusCode::CONFLICT,
            "Manage your existing subscription in the billing portal",
        ));
    }
    if let Some(session) = &session {
        let existing = stripe
            .request(&format!("checkout/sessions/{session}"), &[], None)
            .await?;
        if existing["status"] == "open" {
            return Ok(Json(json!({"url":required(&existing,"url")?})));
        }
        if existing["status"] == "complete" && existing["payment_status"] == "unpaid" {
            return Err(Error(
                StatusCode::CONFLICT,
                "Your previous payment is processing. Check the billing portal.",
            ));
        }
    }
    let key = format!(
        "checkout-{}-{}",
        user.id,
        session.as_deref().unwrap_or("initial")
    );
    let url = &app.0.origin;
    let checkout = stripe
        .request(
            "checkout/sessions",
            &[
                ("mode", "subscription"),
                ("customer", &customer),
                ("line_items[0][price]", &stripe.price),
                ("line_items[0][quantity]", "1"),
                ("payment_method_types[0]", "card"),
                ("success_url", &format!("{url}/?billing=success")),
                ("cancel_url", &format!("{url}/?billing=canceled")),
            ],
            Some(&key),
        )
        .await?;
    sqlx::query("UPDATE users SET checkout=$1 WHERE id=$2")
        .bind(required(&checkout, "id")?)
        .bind(&user.id)
        .execute(app.db())
        .await?;
    Ok(Json(json!({"url":required(&checkout,"url")?})))
}

pub async fn portal(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::user(&app, &headers).await?;
    let stripe = stripe(&app)?;
    let customer: Option<String> =
        sqlx::query_scalar("SELECT stripe_customer FROM users WHERE id=$1")
            .bind(&user.id)
            .fetch_one(app.db())
            .await?;
    let customer = customer.ok_or(Error(
        StatusCode::CONFLICT,
        "Start checkout to create a billing account",
    ))?;
    let portal = stripe
        .request(
            "billing_portal/sessions",
            &[("customer", &customer), ("return_url", &app.0.origin)],
            None,
        )
        .await?;
    Ok(Json(json!({"url":required(&portal,"url")?})))
}

struct SubscriptionStatus {
    managed: bool,
}

async fn refresh(app: &App, stripe: &Stripe, customer: &str) -> Result<SubscriptionStatus> {
    let mut path = format!("subscriptions?customer={customer}&status=all&limit=100");
    let mut subscribed = false;
    let mut managed = false;
    loop {
        let result = stripe.request(&path, &[], None).await?;
        let data = result["data"]
            .as_array()
            .ok_or(Error::unavailable("Stripe response was incomplete"))?;
        for subscription in data {
            let status = subscription["status"].as_str().unwrap_or_default();
            let eligible = matches!(status, "active" | "trialing");
            let plan = subscription["items"]["data"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["price"]["id"] == stripe.price));
            subscribed |= eligible && plan;
            managed |= !matches!(status, "canceled" | "incomplete_expired");
        }
        if result["has_more"] != true {
            break;
        }
        let last = data
            .last()
            .ok_or(Error::unavailable("Stripe response was incomplete"))?;
        path = format!(
            "subscriptions?customer={customer}&status=all&limit=100&starting_after={}",
            required(last, "id")?
        );
    }
    sqlx::query("UPDATE users SET subscribed=$1 WHERE stripe_customer=$2")
        .bind(subscribed)
        .bind(customer)
        .execute(app.db())
        .await?;
    Ok(SubscriptionStatus { managed })
}

pub async fn webhook(
    State(app): State<App>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<StatusCode> {
    let stripe = stripe(&app)?;
    stripe.verify(
        headers
            .get("stripe-signature")
            .and_then(|s| s.to_str().ok())
            .unwrap_or_default(),
        &body,
    )?;
    let event: Value =
        serde_json::from_slice(&body).map_err(|_| Error::invalid("Invalid Stripe event"))?;
    let kind = event["type"].as_str().unwrap_or_default();
    if kind.starts_with("customer.subscription.") || kind == "checkout.session.completed" {
        if let Some(customer) = event["data"]["object"]["customer"].as_str() {
            let _guard = app.0.billing_lock.lock().await;
            let exists: bool =
                sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE stripe_customer=$1)")
                    .bind(customer)
                    .fetch_one(app.db())
                    .await?;
            if exists {
                refresh(&app, stripe, customer).await?;
            }
        }
    }
    Ok(StatusCode::NO_CONTENT)
}
