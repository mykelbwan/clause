use std::io::{self, Read};

use noid_poseidon2b::primitives::Address;
use noid_tx::experimental_object::{
    integer_program::{
        self as native, Instruction, Opcode, Operand, Predicate, Register, EMPTY_PROGRAM,
        PROGRAM_STEPS,
    },
    policy, ObjectOpening, ObjectRules,
};
use serde::{Deserialize, Deserializer};
use serde_json::json;

const MAX_INPUT_BYTES: u64 = 128 * 1024;

fn de_u64<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum U64OrStr {
        Num(u64),
        Str(String),
    }

    match U64OrStr::deserialize(deserializer)? {
        U64OrStr::Num(v) => Ok(v),
        U64OrStr::Str(s) => {
            if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
                return Err(serde::de::Error::custom(format!(
                    "expected canonical decimal u64 string, got \"{s}\""
                )));
            }
            if s.len() > 1 && s.starts_with('0') {
                return Err(serde::de::Error::custom(format!(
                    "u64 string must not have leading zeroes: \"{s}\""
                )));
            }
            s.parse::<u64>()
                .map_err(|e| serde::de::Error::custom(format!("invalid u64 \"{s}\": {e}")))
        }
    }
}

#[derive(Deserialize)]
struct InstructionDef {
    opcode: Opcode,
    destination: Register,
    left: Operand,
    right: Operand,
    predicate: Predicate,
    #[serde(deserialize_with = "de_u64")]
    immediate: u64,
}

#[derive(Deserialize)]
struct ProgramDefinition {
    #[serde(deserialize_with = "de_state_pair")]
    state: [u64; 2],
    program: Vec<InstructionDef>,
    claim_authority: String,
    recovery_authority: String,
    claim_recipient: String,
    recovery_recipient: String,
    #[serde(deserialize_with = "de_u64")]
    deadline_height: u64,
    #[serde(deserialize_with = "de_u64")]
    max_fee_micronoid: u64,
    #[serde(deserialize_with = "de_u64")]
    max_payout_micronoid: u64,
    #[serde(deserialize_with = "de_u64")]
    min_retained_micronoid: u64,
    claim_can_continue: bool,
    claim_can_close: bool,
    recovery_can_continue: bool,
    recovery_can_close: bool,
    unrestricted_payout_recipient: bool,
}

fn de_state_pair<'de, D>(deserializer: D) -> Result<[u64; 2], D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    struct Item(#[serde(deserialize_with = "de_u64")] u64);
    let pair: [Item; 2] = Deserialize::deserialize(deserializer)?;
    Ok([pair[0].0, pair[1].0])
}

#[derive(Deserialize)]
struct Envelope {
    kind: String,
    definition: ProgramDefinition,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum InputPayload {
    Wrapped(Envelope),
    Direct(ProgramDefinition),
}

fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn parse_addr(field: &str, text: &str) -> Result<Address, String> {
    Address::parse(text).map_err(|e| format!("invalid {field} address \"{text}\": {e}"))
}

fn run() -> Result<String, String> {
    let mut raw = String::new();
    io::stdin()
        .take(MAX_INPUT_BYTES + 1)
        .read_to_string(&mut raw)
        .map_err(|e| format!("failed to read stdin: {e}"))?;
    if raw.len() as u64 > MAX_INPUT_BYTES {
        return Err(format!("input exceeds {MAX_INPUT_BYTES} bytes"));
    }
    if raw.trim().is_empty() {
        return Err("empty stdin; expected custom_program JSON".to_string());
    }

    let payload: InputPayload =
        serde_json::from_str(&raw).map_err(|e| format!("invalid JSON definition: {e}"))?;
    let def = match payload {
        InputPayload::Wrapped(env) => {
            if env.kind != "custom_program" {
                return Err(format!(
                    "unsupported definition kind \"{}\" (expected \"custom_program\")",
                    env.kind
                ));
            }
            env.definition
        }
        InputPayload::Direct(d) => d,
    };

    if def.program.len() > PROGRAM_STEPS {
        return Err(format!(
            "program has {} instructions (max {PROGRAM_STEPS})",
            def.program.len()
        ));
    }

    let mut program = EMPTY_PROGRAM;
    for (idx, step) in def.program.iter().enumerate() {
        let instr = Instruction {
            opcode: step.opcode,
            destination: step.destination,
            left: step.left,
            right: step.right,
            predicate: step.predicate,
            immediate: step.immediate,
        };
        program[idx] = instr.to_fields();
    }

    let modes = (u8::from(def.claim_can_continue) * policy::CLAIM_CONTINUE)
        | (u8::from(def.claim_can_close) * policy::CLAIM_CLOSE)
        | (u8::from(def.recovery_can_continue) * policy::RECOVERY_CONTINUE)
        | (u8::from(def.recovery_can_close) * policy::RECOVERY_CLOSE)
        | (u8::from(def.unrestricted_payout_recipient) * policy::ANY_PAYOUT_RECIPIENT);

    let opening = ObjectOpening {
        program,
        state: native::pack_state(def.state),
        claim_authority: parse_addr("claim_authority", &def.claim_authority)?,
        recovery_authority: parse_addr("recovery_authority", &def.recovery_authority)?,
        claim_recipient: parse_addr("claim_recipient", &def.claim_recipient)?,
        recovery_recipient: parse_addr("recovery_recipient", &def.recovery_recipient)?,
        deadline: def.deadline_height,
        rules: ObjectRules {
            max_fee: def.max_fee_micronoid,
            max_payout: def.max_payout_micronoid,
            min_retained: def.min_retained_micronoid,
            modes,
        },
    };

    opening
        .validate()
        .map_err(|e| format!("invalid ABI 3 opening: {e:?}"))?;

    let opening_bytes = opening
        .to_bytes()
        .map_err(|e| format!("failed to serialize NOIDOBJ3 opening: {e:?}"))?;
    let code_id = opening.code_id();
    let address = opening.root().to_bech32();
    let state_bytes = opening.state.0.to_le_bytes();

    Ok(json!({
        "address": address,
        "opening_hex": to_hex(&opening_bytes),
        "code_id": to_hex(&code_id),
        "state_hex": to_hex(&state_bytes),
    })
    .to_string())
}

fn main() {
    match run() {
        Ok(out) => {
            println!("{out}");
        }
        Err(err) => {
            eprintln!("clause-encoder: {err}");
            std::process::exit(1);
        }
    }
}
