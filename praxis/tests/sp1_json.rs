//! `public_from_json` reads the proof's five public inputs, and nothing else.
use ark_bls12_381::Fr;
use std::str::FromStr;
use tacit_praxis::sp1::public_from_json;

fn five() -> Vec<Fr> {
    ["1", "2", "3", "4", "5"].iter().map(|x| Fr::from_str(x).unwrap()).collect()
}

#[test]
fn reads_five_inputs_whatever_the_whitespace() {
    assert_eq!(public_from_json(r#"{"public_inputs":["1","2","3","4","5"]}"#), five());
    assert_eq!(public_from_json("{\n  \"proof\": \"0x01\",\n  \"public_inputs\" :\n  [ \"1\" ,\n \"2\",\"3\", \"4\",\"5\" ]\n}"), five());
}

#[test]
#[should_panic(expected = "not an array")]
fn does_not_read_an_array_that_belongs_to_another_member() {
    // the first `[` after the key is the next member's: the old reader took it and returned five wrong inputs
    public_from_json(r#"{"public_inputs": 7, "other": ["1","2","3","4","5"]}"#);
}

#[test]
#[should_panic(expected = "five public inputs")]
fn refuses_four_inputs() {
    public_from_json(r#"{"public_inputs":["1","2","3","4"]}"#);
}

#[test]
#[should_panic(expected = "five public inputs")]
fn refuses_six_inputs() {
    public_from_json(r#"{"public_inputs":["1","2","3","4","5","6"]}"#);
}

#[test]
#[should_panic(expected = "not a decimal number")]
fn refuses_a_non_decimal_input() {
    public_from_json(r#"{"public_inputs":["1","2","0x3","4","5"]}"#);
}

#[test]
#[should_panic(expected = "not a decimal number")]
fn refuses_an_empty_input() {
    public_from_json(r#"{"public_inputs":["1","2","","4","5"]}"#);
}
