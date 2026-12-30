//! The gateway owns storage. Project each SDK span onto the private reply
//! instead of opening a database, starting an exporter thread or calling OTLP.
use crate::wire::Command;
use opentelemetry::{
    Context, KeyValue, Value as Attribute,
    propagation::TextMapPropagator,
    trace::{Span as _, Status, TraceContextExt, Tracer, TracerProvider},
};
use opentelemetry_sdk::{
    Resource,
    propagation::TraceContextPropagator,
    trace::{SdkTracer, SdkTracerProvider, Span},
};
use serde_json::{Value, json};
use std::{
    cell::OnceCell,
    collections::HashMap,
    time::{Instant, UNIX_EPOCH},
};

#[derive(Default)]
pub struct Telemetry(OnceCell<SdkTracer>);

pub struct Operation {
    span: Span,
    started: Instant,
}

impl Telemetry {
    pub fn start(&self, command: &Command, header: Option<&str>) -> Option<Operation> {
        let name = match command {
            Command::Open(_) => "turnforge.open",
            Command::Prompt { .. } => "turnforge.prompt",
            Command::Close { .. } => "turnforge.close",
            _ => return None,
        };
        let header = header.filter(|s| s.len() == 55 && s.starts_with("00-"))?;
        let carrier = HashMap::from([("traceparent".to_owned(), header.to_owned())]);
        let parent = TraceContextPropagator::new().extract_with_context(&Context::new(), &carrier);
        if !parent.span().span_context().is_sampled() {
            return None;
        }
        let tracer = self.0.get_or_init(|| {
            SdkTracerProvider::builder()
                .with_resource(Resource::builder_empty().build())
                .build()
                .tracer("lexdistill-turnforge")
        });
        let span = tracer.start_with_context(name, &parent);
        Some(Operation {
            span,
            started: Instant::now(),
        })
    }
}

impl Operation {
    pub fn usage(&mut self, input: u64, output: u64) {
        // Never round values across the JSON/JavaScript boundary.
        if input.max(output) <= 9_007_199_254_740_991 {
            self.span.set_attributes([
                KeyValue::new("gen_ai.usage.input_tokens", input as i64),
                KeyValue::new("gen_ai.usage.output_tokens", output as i64),
            ]);
        }
    }

    pub fn finish(mut self, failed: bool) -> Option<Value> {
        if failed {
            self.span.set_status(Status::error("failed"));
        }
        let elapsed = self.started.elapsed();
        let data = self.span.exported_data()?;
        self.span
            .end_with_timestamp(data.start_time.checked_add(elapsed)?);
        let start = data.start_time.duration_since(UNIX_EPOCH).ok()?;
        let mut wire = json!({
            "traceId":data.span_context.trace_id().to_string(),
            "parentSpanId":data.parent_span_id.to_string(),
            "spanId":data.span_context.span_id().to_string(),
            "name":data.name,
            "startTimeMs":start.as_secs_f64()*1000.0,
            "durationMs":elapsed.as_secs_f64()*1000.0,
            "failed":matches!(data.status,Status::Error { .. }),
        });
        for attr in data.attributes {
            if let Attribute::I64(count) = attr.value {
                match attr.key.as_str() {
                    "gen_ai.usage.input_tokens" => wire["inputTokens"] = json!(count),
                    "gen_ai.usage.output_tokens" => wire["outputTokens"] = json!(count),
                    _ => {}
                }
            }
        }
        Some(wire)
    }
}
