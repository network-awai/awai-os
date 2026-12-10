#![cfg(debug_assertions)]

use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
    webview::InvokeRequest,
    Manager, State, WebviewWindowBuilder,
};

// Model names, route and error codes are fixture values. The transport opens no sockets.
const MODEL_A: &str = "fixture-model-a";
const MODEL_B: &str = "fixture-model-b";
const URL: &str = "https://127.0.0.1:14443/fixture/complete";
const COMMAND: &str = "fixture_closed_inference";
const SYNTHETIC_INPUT: &str = "Reply with the fixed fixture marker.";
const MAX_INPUT_BYTES: usize = 64;
const CSP: &str = "default-src 'none'; connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; form-action 'none'";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    method: String,
    url: String,
    model: String,
    input: String,
}

// These verdicts stand in for host-owned auth and consent. Neither is supplied through IPC.
#[derive(Clone, Copy)]
enum MockAuth {
    Approved,
    Missing,
    Refused,
}

#[derive(Clone, Copy)]
enum MockConsent {
    Approved,
    Denied,
    Canceled,
}

#[derive(Clone, Copy)]
enum Stub {
    EchoModel,
    FlatCapacity,
    NestedCapacity,
    UnprovenCapacity,
    ExecutionUnknown,
    Unreachable,
    MismatchedModel,
    MissingModel,
    Redirect,
}

struct Response {
    status: u16,
    retry_after: Option<&'static str>,
    body: Value,
}

struct Fixture {
    auth: MockAuth,
    consent: Option<MockConsent>,
    stub: Stub,
    transport_attempts: usize,
    backend_models: Vec<String>,
}

#[tauri::command]
fn fixture_closed_inference(
    request: Request,
    fixture: State<'_, Mutex<Fixture>>,
) -> Result<Value, &'static str> {
    if request.method != "POST" || request.url != URL {
        return Err("fixture-undeclared-route");
    }
    if !matches!(request.model.as_str(), MODEL_A | MODEL_B) {
        return Err("fixture-undeclared-model");
    }
    if request.input.len() > MAX_INPUT_BYTES || request.input != SYNTHETIC_INPUT {
        return Err("fixture-invalid-synthetic-input");
    }

    let mut fixture = fixture.lock().unwrap();
    match fixture.auth {
        MockAuth::Approved => (),
        MockAuth::Missing => return Err("fixture-auth-missing"),
        MockAuth::Refused => return Err("fixture-auth-refused"),
    }
    match fixture.consent.take() {
        Some(MockConsent::Approved) => (),
        Some(MockConsent::Denied) => return Err("fixture-consent-denied"),
        Some(MockConsent::Canceled) => return Err("fixture-consent-canceled"),
        None => return Err("fixture-consent-required"),
    }

    let response = dispatch(&mut fixture, &request.model)?;
    let error = &response.body["error"];
    let flat_capacity = error == "fixture-flat-capacity"
        && response.body["executed"] == false
        && response.retry_after == Some("1");
    let nested_capacity = error["code"] == "fixture-nested-capacity" && error["executed"] == false;
    match response.status {
        200 => (),
        503 if flat_capacity || nested_capacity => return Err("fixture-no-capacity"),
        502 if error["code"] == "fixture-unknown-execution" && error["retryable"] == false => {
            return Err("fixture-execution-unknown");
        }
        _ => return Err("fixture-response-refused"),
    }
    let model = response.body["model"]
        .as_str()
        .filter(|model| !model.is_empty())
        .ok_or("fixture-response-model-missing")?;
    if model != request.model {
        return Err("fixture-response-model-mismatch");
    }
    Ok(json!({"model": model, "output": "FIXTURE_MARKER"}))
}

fn dispatch(fixture: &mut Fixture, model: &str) -> Result<Response, &'static str> {
    fixture.transport_attempts += 1;
    // The mock transport can report a redirect from its front door. No backend is called
    // on a redirect or when the transport is unreachable. There is no alternate provider.
    match fixture.stub {
        Stub::Unreachable => return Err("fixture-unreachable"),
        Stub::Redirect => return Err("fixture-redirect-refused"),
        _ => (),
    }
    fixture.backend_models.push(model.to_owned());
    let (status, retry_after, body) = match fixture.stub {
        Stub::EchoModel => (200, None, json!({"model": model})),
        Stub::FlatCapacity => (
            503,
            Some("1"),
            json!({"error": "fixture-flat-capacity", "executed": false}),
        ),
        Stub::NestedCapacity => (
            503,
            None,
            json!({"error": {"code": "fixture-nested-capacity", "executed": false}}),
        ),
        Stub::UnprovenCapacity => (
            503,
            None,
            json!({"error": {"code": "fixture-nested-capacity", "detail": "fixture-body-must-stay-hidden"}}),
        ),
        Stub::ExecutionUnknown => (
            502,
            None,
            json!({"error": {"code": "fixture-unknown-execution", "retryable": false}}),
        ),
        Stub::MismatchedModel => (
            200,
            None,
            json!({"model": if model == MODEL_A { MODEL_B } else { MODEL_A }}),
        ),
        Stub::MissingModel => (200, None, json!({})),
        Stub::Unreachable | Stub::Redirect => unreachable!(),
    };
    Ok(Response {
        status,
        retry_after,
        body,
    })
}

fn request(model: &str) -> Value {
    json!({"method": "POST", "url": URL, "model": model, "input": SYNTHETIC_INPUT})
}

struct Observation {
    responses: Vec<Result<Value, Value>>,
    attempts: usize,
    backend_models: Vec<String>,
}

fn invoke(
    auth: MockAuth,
    consent: Option<MockConsent>,
    stub: Stub,
    requests: &[Value],
) -> Observation {
    let mut context = mock_context(noop_assets());
    context.config_mut().app.security.csp = Some(
        serde_json::from_value(json!(CSP)).expect("fixture CSP must parse with the Tauri schema"),
    );
    let app = mock_builder()
        .manage(Mutex::new(Fixture {
            auth,
            consent,
            stub,
            transport_attempts: 0,
            backend_models: Vec::new(),
        }))
        .invoke_handler(tauri::generate_handler![fixture_closed_inference])
        .build(context)
        .unwrap();
    assert_eq!(
        serde_json::to_value(&app.config().app.security.csp).unwrap(),
        json!(CSP)
    );
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let responses = requests
        .iter()
        .map(|request| {
            get_ipc_response(
                &webview,
                InvokeRequest {
                    cmd: COMMAND.into(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: "tauri://localhost".parse().unwrap(),
                    body: InvokeBody::Json(json!({"request": request})),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.into(),
                },
            )
            .map(|response| response.deserialize().unwrap())
        })
        .collect();
    let fixture = app.state::<Mutex<Fixture>>();
    let fixture = fixture.lock().unwrap();
    Observation {
        responses,
        attempts: fixture.transport_attempts,
        backend_models: fixture.backend_models.clone(),
    }
}

fn assert_error(observation: Observation, error: &str, attempts: usize, backend: &[&str]) {
    assert_eq!(observation.responses, [Err(json!(error))]);
    assert_eq!(observation.attempts, attempts);
    assert_eq!(observation.backend_models, backend);
}

fn assert_selected_model(model: &str) {
    let observation = invoke(
        MockAuth::Approved,
        Some(MockConsent::Approved),
        Stub::EchoModel,
        &[request(model), request(model)],
    );
    assert_eq!(
        observation.responses,
        [
            Ok(json!({"model": model, "output": "FIXTURE_MARKER"})),
            Err(json!("fixture-consent-required")),
        ]
    );
    assert_eq!(observation.attempts, 1);
    assert_eq!(observation.backend_models, [model]);
}

#[test]
fn first_model_dispatches_once_and_identifies_the_returned_model() {
    assert_selected_model(MODEL_A);
}

#[test]
fn second_model_dispatches_once_and_identifies_the_returned_model() {
    assert_selected_model(MODEL_B);
}

#[test]
fn missing_or_refused_mock_auth_stops_before_dispatch() {
    for (auth, error) in [
        (MockAuth::Missing, "fixture-auth-missing"),
        (MockAuth::Refused, "fixture-auth-refused"),
    ] {
        let observation = invoke(
            auth,
            Some(MockConsent::Approved),
            Stub::EchoModel,
            &[request(MODEL_A)],
        );
        assert_error(observation, error, 0, &[]);
    }
}

#[test]
fn denied_canceled_or_absent_mock_consent_stops_before_dispatch() {
    for (consent, error) in [
        (Some(MockConsent::Denied), "fixture-consent-denied"),
        (Some(MockConsent::Canceled), "fixture-consent-canceled"),
        (None, "fixture-consent-required"),
    ] {
        let observation = invoke(
            MockAuth::Approved,
            consent,
            Stub::EchoModel,
            &[request(MODEL_A)],
        );
        assert_error(observation, error, 0, &[]);
    }
}

#[test]
fn native_revalidation_refuses_undeclared_model_method_origin_path_and_query() {
    for (field, value, error) in [
        ("model", "fixture/unknown", "fixture-undeclared-model"),
        ("method", "GET", "fixture-undeclared-route"),
        (
            "url",
            "http://127.0.0.1:14443/fixture/complete",
            "fixture-undeclared-route",
        ),
        (
            "url",
            "https://127.0.0.1:14444/fixture/complete",
            "fixture-undeclared-route",
        ),
        (
            "url",
            "https://127.0.0.1:14443/fixture/other",
            "fixture-undeclared-route",
        ),
        (
            "url",
            "https://127.0.0.1:14443/fixture/complete?other=1",
            "fixture-undeclared-route",
        ),
        (
            "input",
            "Unrecognized input",
            "fixture-invalid-synthetic-input",
        ),
    ] {
        let mut modified = request(MODEL_A);
        modified[field] = json!(value);
        let observation = invoke(
            MockAuth::Approved,
            Some(MockConsent::Approved),
            Stub::EchoModel,
            &[modified],
        );
        assert_error(observation, error, 0, &[]);
    }
    let mut oversized = request(MODEL_A);
    oversized["input"] = json!("x".repeat(MAX_INPUT_BYTES + 1));
    let observation = invoke(
        MockAuth::Approved,
        Some(MockConsent::Approved),
        Stub::EchoModel,
        &[oversized],
    );
    assert_error(observation, "fixture-invalid-synthetic-input", 0, &[]);
}

#[test]
fn capacity_unreachable_and_execution_unknown_have_distinct_errors_and_no_replay() {
    for model in [MODEL_A, MODEL_B] {
        for (stub, error) in [
            (Stub::FlatCapacity, "fixture-no-capacity"),
            (Stub::NestedCapacity, "fixture-no-capacity"),
            (Stub::UnprovenCapacity, "fixture-response-refused"),
            (Stub::ExecutionUnknown, "fixture-execution-unknown"),
        ] {
            let observation = invoke(
                MockAuth::Approved,
                Some(MockConsent::Approved),
                stub,
                &[request(model)],
            );
            assert_error(observation, error, 1, &[model]);
        }
        let unreachable = invoke(
            MockAuth::Approved,
            Some(MockConsent::Approved),
            Stub::Unreachable,
            &[request(model)],
        );
        assert_error(unreachable, "fixture-unreachable", 1, &[]);
    }
}

#[test]
fn redirect_has_one_transport_attempt_and_zero_backend_calls() {
    let observation = invoke(
        MockAuth::Approved,
        Some(MockConsent::Approved),
        Stub::Redirect,
        &[request(MODEL_B)],
    );
    assert_error(observation, "fixture-redirect-refused", 1, &[]);
}

#[test]
fn response_without_the_selected_model_is_rejected_without_fallback() {
    for model in [MODEL_A, MODEL_B] {
        for (stub, error) in [
            (Stub::MismatchedModel, "fixture-response-model-mismatch"),
            (Stub::MissingModel, "fixture-response-model-missing"),
        ] {
            let observation = invoke(
                MockAuth::Approved,
                Some(MockConsent::Approved),
                stub,
                &[request(model)],
            );
            assert_error(observation, error, 1, &[model]);
        }
    }
}
