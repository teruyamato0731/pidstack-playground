//! Sampled-data plants driven by the published pidstack controller.
//! This simulation is educational and is not a physical actuator interface.

use pidstack::{
    AntiWindup, ControlTerms, Controller, ControllerBuilder, ControllerConfig, DirectReference,
    Feedforward, OutputSlew, PidConfig, ProfileReference, Range, RateLimiterConfig,
    ReferenceGenerator, TrapezoidalProfiler, TrapezoidalProfilerConfig,
};
use wasm_bindgen::prelude::*;

const DT: f64 = 0.02;
const STEPS: usize = 500;
const DISTURBANCE_STEP: usize = 250;
const RETURN_STEP: usize = STEPS / 2;
const ROW_SIZE: usize = 13;

/// Supported educational plant models.
#[wasm_bindgen]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlantModel {
    FirstOrder,
    SecondOrder,
}

/// Numeric settings for the browser simulation.
#[wasm_bindgen]
#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub kp: f64,
    pub ki: f64,
    pub kd: f64,
    pub tau_d: f64,
    pub target: f64,
    pub profile_enabled: bool,
    pub return_to_zero: bool,
    pub feedforward_enabled: bool,
    pub max_velocity: f64,
    pub max_acceleration: f64,
    pub output_limit: f64,
    pub output_slew_enabled: bool,
    pub rise_rate: f64,
    pub fall_rate: f64,
    pub plant_model: PlantModel,
    pub plant_gain: f64,
    pub plant_tau: f64,
    pub plant_omega: f64,
    pub plant_damping: f64,
    pub separate_ff_model: bool,
    pub ff_gain: f64,
    pub ff_tau: f64,
    pub ff_omega: f64,
    pub ff_damping: f64,
    pub disturbance: f64,
    pub anti_windup: bool,
    pub beta: f64,
    pub gamma: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            kp: 2.0,
            ki: 1.0,
            kd: 0.1,
            tau_d: 0.05,
            target: 1.0,
            profile_enabled: false,
            return_to_zero: false,
            feedforward_enabled: false,
            max_velocity: 1.0,
            max_acceleration: 2.0,
            output_limit: 2.0,
            output_slew_enabled: false,
            rise_rate: 1.0,
            fall_rate: 2.0,
            plant_model: PlantModel::FirstOrder,
            plant_gain: 1.0,
            plant_tau: 1.0,
            plant_omega: 2.0,
            plant_damping: 0.3,
            separate_ff_model: false,
            ff_gain: 1.0,
            ff_tau: 1.0,
            ff_omega: 2.0,
            ff_damping: 0.3,
            disturbance: 0.0,
            anti_windup: true,
            beta: 1.0,
            gamma: 0.0,
        }
    }
}

#[wasm_bindgen]
impl Settings {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
}

impl Settings {
    // Use the actual parameters by default; opt into an independent nominal model.
    fn nominal_model(mut self) -> Self {
        if self.separate_ff_model {
            self.plant_gain = self.ff_gain;
            self.plant_tau = self.ff_tau;
            self.plant_omega = self.ff_omega;
            self.plant_damping = self.ff_damping;
        }
        self
    }

    fn validate(self) -> Result<(), &'static str> {
        if self.profile_enabled && self.return_to_zero {
            return Err("Step-and-return is a direct reference mode.");
        }
        let ranges = [
            (self.kp, 0.0, 20.0),
            (self.ki, 0.0, 20.0),
            (self.kd, 0.0, 5.0),
            (self.tau_d, 0.0, 1.0),
            (self.beta, 0.0, 1.0),
            (self.gamma, 0.0, 1.0),
            (self.target, -5.0, 5.0),
            (self.max_velocity, 0.1, 5.0),
            (self.max_acceleration, 0.1, 10.0),
            (self.output_limit, 0.05, 20.0),
            (self.rise_rate, 0.0, 20.0),
            (self.fall_rate, 0.0, 20.0),
            (self.plant_gain, 0.25, 4.0),
            (self.plant_tau, 0.05, 5.0),
            (self.plant_omega, 0.25, 12.0),
            (self.plant_damping, 0.0, 2.0),
            (self.ff_gain, 0.25, 4.0),
            (self.ff_tau, 0.05, 5.0),
            (self.ff_omega, 0.25, 12.0),
            (self.ff_damping, 0.0, 2.0),
            (self.disturbance, -5.0, 5.0),
        ];
        if ranges
            .into_iter()
            .all(|(value, min, max)| (min..=max).contains(&value))
        {
            Ok(())
        } else {
            Err("Invalid simulation settings: choose finite values within the displayed ranges.")
        }
    }
}

/// Exact zero-order-hold state transition for
/// y'' + 2*zeta*omega*y' + omega^2*y = omega^2*input.
/// Advance the displacement relative to the constant input and its velocity.
struct SecondOrderStep {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
}

impl SecondOrderStep {
    fn new(omega: f64, zeta: f64) -> Self {
        let alpha = zeta * omega;
        let discriminant = omega * omega * (zeta * zeta - 1.0);
        let (cosine, sine_over_root) = if discriminant > 0.0 {
            let root = discriminant.sqrt();
            ((root * DT).cosh(), (root * DT).sinh() / root)
        } else if discriminant < 0.0 {
            let root = (-discriminant).sqrt();
            ((root * DT).cos(), (root * DT).sin() / root)
        } else {
            (1.0, DT)
        };
        let decay = (-alpha * DT).exp();
        Self {
            a: decay * (cosine + alpha * sine_over_root),
            b: decay * sine_over_root,
            c: -decay * omega * omega * sine_over_root,
            d: decay * (cosine - alpha * sine_over_root),
        }
    }

    fn advance(&self, position: f64, velocity: f64, input: f64) -> (f64, f64) {
        let displacement = position - input;
        (
            input + self.a * displacement + self.b * velocity,
            self.c * displacement + self.d * velocity,
        )
    }
}

// Continuous-time inverse of the nominal plant. The
// returned contribution is before total-command limits and zero-order hold.
fn model_feedforward(settings: Settings, reference: ProfileReference<f64>) -> f64 {
    let numerator = match settings.plant_model {
        PlantModel::FirstOrder => reference.position + settings.plant_tau * reference.velocity,
        PlantModel::SecondOrder => {
            reference.position
                + 2.0 * settings.plant_damping / settings.plant_omega * reference.velocity
                + reference.acceleration / settings.plant_omega.powi(2)
        }
    };
    numerator / settings.plant_gain
}

/// Rows [time, applied reference position, measured response, held command,
/// reference velocity, reference acceleration, raw feedforward contribution,
/// proportional, integral, derivative, unclamped output, effective lower and upper bounds].
/// At each interval start the Controller advances its reference by DT, then
/// applies that sample for the following held-command interval. The final row
/// repeats the last applied reference and command without another update.
/// Direct mode uses zero placeholders for reference velocity and acceleration.
/// With feedforward disabled the raw contribution is zero.
pub fn simulate_response(settings: Settings) -> Result<Vec<f64>, &'static str> {
    settings.validate()?;
    let config = ControllerConfig {
        pid: PidConfig {
            kp: settings.kp,
            ki: settings.ki,
            kd: settings.kd,
            beta: settings.beta,
            gamma: settings.gamma,
            tau_d: settings.tau_d,
        },
        output_bounds: Range::new(-settings.output_limit, settings.output_limit)
            .map_err(|_| "Invalid output limit")?,
    };
    let anti_windup = if settings.anti_windup {
        AntiWindup::PartialIntegration
    } else {
        AntiWindup::None
    };
    let builder = Controller::builder(config).anti_windup(anti_windup);
    let nominal = settings.nominal_model();
    if settings.profile_enabled {
        let profiler = TrapezoidalProfiler::new(TrapezoidalProfilerConfig {
            max_velocity: settings.max_velocity,
            max_acceleration: settings.max_acceleration,
        })
        .map_err(|_| "Invalid motion profile")?;
        let builder = builder.profiler(profiler);
        let sample = |p: &TrapezoidalProfiler<f64>, _target| p.reference();
        if settings.feedforward_enabled {
            let builder =
                builder.feedforward(|r: ProfileReference<f64>, _dt| model_feedforward(nominal, r));
            simulate_controller(settings, builder, sample)
        } else {
            simulate_controller(settings, builder, sample)
        }
    } else {
        // A direct step has no finite velocity/acceleration at the jump.
        // Use the static contribution alone rather than differentiating it.
        let sample = |_: &DirectReference, target| ProfileReference {
            position: target,
            velocity: 0.0,
            acceleration: 0.0,
        };
        if settings.feedforward_enabled {
            let builder = builder.feedforward(|target: f64, _dt| target / nominal.plant_gain);
            simulate_controller(settings, builder, sample)
        } else {
            simulate_controller(settings, builder, sample)
        }
    }
}

fn simulate_controller<P, F>(
    settings: Settings,
    builder: ControllerBuilder<f64, P, F>,
    sample: impl Fn(&P, f64) -> ProfileReference<f64>,
) -> Result<Vec<f64>, &'static str>
where
    P: ReferenceGenerator<f64>,
    F: Feedforward<f64, P::Reference>,
{
    if settings.output_slew_enabled {
        let builder = builder
            .output_slew(RateLimiterConfig {
                rise_rate: settings.rise_rate,
                fall_rate: settings.fall_rate,
            })
            .map_err(|_| "Invalid output slew limit")?;
        simulate_with_builder(settings, builder, sample)
    } else {
        simulate_with_builder(settings, builder, sample)
    }
}

fn simulate_with_builder<P, F, S>(
    settings: Settings,
    builder: ControllerBuilder<f64, P, F, S>,
    sample: impl Fn(&P, f64) -> ProfileReference<f64>,
) -> Result<Vec<f64>, &'static str>
where
    P: ReferenceGenerator<f64>,
    F: Feedforward<f64, P::Reference>,
    S: OutputSlew<f64>,
{
    let mut controller = builder.build().map_err(|_| "Invalid PID configuration")?;
    controller.reset(0.0, 0.0, 0.0);
    let mut target = settings.target;
    controller.set_target(target);
    simulate_plant(settings, |step, y| {
        if settings.return_to_zero && step == RETURN_STEP {
            target = 0.0;
            // Preserve the PID state. Resetting here would hide windup.
            controller.set_target(target);
        }
        let terms = controller.update_with_terms(y, DT);
        (sample(controller.profiler(), target), terms)
    })
}

fn simulate_plant(
    settings: Settings,
    mut update: impl FnMut(usize, f64) -> (ProfileReference<f64>, ControlTerms<f64>),
) -> Result<Vec<f64>, &'static str> {
    // Exact zero-order-hold transitions for both plants.
    let alpha = -(-DT / settings.plant_tau).exp_m1();
    let second = SecondOrderStep::new(settings.plant_omega, settings.plant_damping);
    let mut y = 0.0;
    let mut velocity = 0.0;
    let mut samples = Vec::with_capacity((STEPS + 1) * ROW_SIZE);
    let mut held = [0.0; ROW_SIZE];
    for step in 0..STEPS {
        let t = step as f64 * DT;
        let (reference, terms) = update(step, y);
        let command = terms.output;
        held = [
            t,
            reference.position,
            y,
            command,
            reference.velocity,
            reference.acceleration,
            terms.feedforward.unwrap_or(0.0),
            terms.proportional,
            terms.integral,
            terms.derivative,
            terms.unclamped_output,
            terms.effective_bounds.lower(),
            terms.effective_bounds.upper(),
        ];
        if !held.iter().all(|value| value.is_finite()) {
            return Err("The simulation exceeded the representable range.");
        }
        samples.extend_from_slice(&held);
        let disturbance = if step >= DISTURBANCE_STEP {
            settings.disturbance
        } else {
            0.0
        };
        let input = settings.plant_gain * (command + disturbance);
        match settings.plant_model {
            PlantModel::FirstOrder => y += alpha * (input - y),
            PlantModel::SecondOrder => {
                (y, velocity) = second.advance(y, velocity, input);
            }
        }
        if !y.is_finite() || !velocity.is_finite() {
            return Err("The simulation exceeded the representable range.");
        }
    }
    held[0] = STEPS as f64 * DT;
    held[2] = y;
    samples.extend_from_slice(&held);
    Ok(samples)
}

/// WebAssembly bridge: JavaScript receives a Float64Array of simulation rows.
#[wasm_bindgen]
pub fn simulate(settings: &Settings) -> Result<Vec<f64>, JsValue> {
    simulate_response(*settings).map_err(JsValue::from_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actual_terms_explain_windup_and_limits_without_an_extra_update() {
        let settings = Settings {
            kp: 1.0,
            ki: 1.0,
            kd: 0.0,
            target: 2.0,
            output_limit: 1.0,
            return_to_zero: true,
            anti_windup: false,
            ..Settings::default()
        };
        let without = simulate_response(settings).unwrap();
        let with = simulate_response(Settings {
            anti_windup: true,
            ..settings
        })
        .unwrap();
        assert!(without[RETURN_STEP * ROW_SIZE + 8] > with[RETURN_STEP * ROW_SIZE + 8] + 1.0);
        for data in [without, with] {
            for row in data.chunks_exact(ROW_SIZE) {
                assert!((row[7] + row[8] + row[9] + row[6] - row[10]).abs() < 1e-12);
                assert_eq!(row[3], row[10].clamp(row[11], row[12]));
            }
            assert_eq!(
                &data[(STEPS - 1) * ROW_SIZE + 3..STEPS * ROW_SIZE],
                &data[STEPS * ROW_SIZE + 3..]
            );
        }
    }

    #[test]
    fn setpoint_weights_match_two_degree_of_freedom_recurrences() {
        for (beta, gamma) in [(1.0, 1.0), (1.0, 0.0), (0.0, 0.0), (0.0, 1.0), (0.4, 0.6)] {
            for profile_enabled in [false, true] {
                let settings = Settings {
                    beta,
                    gamma,
                    profile_enabled,
                    return_to_zero: !profile_enabled,
                    output_limit: 20.0,
                    anti_windup: false,
                    ..Settings::default()
                };
                let data = simulate_response(settings).unwrap();
                let (mut prev_r, mut prev_y, mut i, mut d) = (0.0, 0.0, 0.0, 0.0);
                for row in data.chunks_exact(ROW_SIZE).take(STEPS) {
                    let (r, y) = (row[1], row[2]);
                    let p = settings.kp * (beta * r - y);
                    i += settings.ki * (r - y) * DT;
                    d = (settings.tau_d * d + gamma * (r - prev_r) - (y - prev_y))
                        / (settings.tau_d + DT);
                    assert!((row[7] - p).abs() < 1e-12);
                    assert!((row[8] - i).abs() < 1e-12);
                    assert!((row[9] - settings.kd * d).abs() < 1e-12);
                    assert_eq!(row[3], row[10].clamp(row[11], row[12]));
                    prev_r = r;
                    prev_y = y;
                }
            }
        }
    }

    #[test]
    fn setpoint_weighting_does_not_change_zero_reference_disturbance_response() {
        let settings = Settings {
            target: 0.0,
            disturbance: 1.0,
            ..Settings::default()
        };
        let baseline = simulate_response(settings).unwrap();
        for (beta, gamma) in [(1.0, 1.0), (0.0, 0.0), (0.0, 1.0), (0.4, 0.6)] {
            assert_eq!(
                baseline,
                simulate_response(Settings {
                    beta,
                    gamma,
                    ..settings
                })
                .unwrap()
            );
        }
    }

    #[test]
    fn zero_gains_keep_plant_at_zero() {
        let data = simulate_response(Settings {
            kp: 0.0,
            ki: 0.0,
            kd: 0.0,
            ..Settings::default()
        })
        .unwrap();
        assert_eq!(data.len(), (STEPS + 1) * ROW_SIZE);
        for (i, row) in data.chunks_exact(ROW_SIZE).enumerate() {
            assert_eq!(row[0], i as f64 * DT);
            assert_eq!(row[1], 1.0);
            assert_eq!(row[2], 0.0);
            assert_eq!(row[3], 0.0);
            assert_eq!(&row[4..11], &[0.0; 7]);
        }
    }

    #[test]
    fn proportional_feedback_matches_discrete_plant_solution() {
        let data = simulate_response(Settings {
            kp: 2.0,
            ki: 0.0,
            kd: 0.0,
            output_limit: 10.0,
            ..Settings::default()
        })
        .unwrap();
        // Exact closed-loop recurrence: y[n+1] = (1 - 3*alpha)*y[n] + 2*alpha.
        let a = 1.0 - 3.0 * (1.0 - (-DT).exp());
        for (i, row) in data.chunks_exact(ROW_SIZE).enumerate() {
            let expected = (2.0 / 3.0) * (1.0 - a.powi(i as i32));
            assert!((row[2] - expected).abs() < 1e-12);
        }
    }

    #[test]
    fn commands_respect_bounds_and_input_disturbance_is_applied_on_time() {
        let data = simulate_response(Settings {
            kp: 20.0,
            ki: 20.0,
            output_limit: 0.1,
            disturbance: 1.0,
            ..Settings::default()
        })
        .unwrap();
        assert!(
            data.chunks_exact(ROW_SIZE)
                .all(|r| r.iter().all(|x| x.is_finite()) && r[3].abs() <= 0.1)
        );
        let before = data[DISTURBANCE_STEP * ROW_SIZE + 2];
        let after = data[(DISTURBANCE_STEP + 1) * ROW_SIZE + 2];
        assert!(after > before);
    }

    #[test]
    fn step_and_return_exposes_windup_without_resetting_the_controller() {
        let settings = Settings {
            kp: 1.0,
            ki: 1.0,
            kd: 0.0,
            target: 2.0,
            output_limit: 1.0,
            return_to_zero: true,
            anti_windup: false,
            ..Settings::default()
        };
        let without = simulate_response(settings).unwrap();
        let with = simulate_response(Settings {
            anti_windup: true,
            ..settings
        })
        .unwrap();
        for data in [&without, &with] {
            assert!(data.chunks_exact(ROW_SIZE).enumerate().all(|(i, row)| {
                row[1] == if i < RETURN_STEP { 2.0 } else { 0.0 }
                    && row[3].abs() <= settings.output_limit
                    && row.iter().all(|x| x.is_finite())
            }));
            assert_eq!(data[(RETURN_STEP - 1) * ROW_SIZE + 3], 1.0);
        }
        // Both saturate before the return; only the unprotected PI remains
        // saturated in the wrong direction immediately after the falling step.
        assert_eq!(without[RETURN_STEP * ROW_SIZE + 3], 1.0);
        assert!(with[RETURN_STEP * ROW_SIZE + 3] < 0.0);
        assert!(without[(STEPS - 1) * ROW_SIZE + 2].abs() > 0.2);
        assert!(with[STEPS * ROW_SIZE + 2].abs() < 0.05);
        let ff = simulate_response(Settings {
            feedforward_enabled: true,
            kp: 0.0,
            ki: 0.0,
            ..settings
        })
        .unwrap();
        assert_eq!(ff[(RETURN_STEP - 1) * ROW_SIZE + 6], 2.0);
        assert_eq!(ff[RETURN_STEP * ROW_SIZE + 6], 0.0);
        assert!(
            simulate_response(Settings {
                profile_enabled: true,
                ..settings
            })
            .is_err()
        );
    }

    #[test]
    fn second_order_matches_closed_form_step_response() {
        let omega = 2.0;
        for zeta in [0.0, 0.3, 1.0 - 1e-12, 1.0, 1.0 + 1e-12, 2.0] {
            let transition = SecondOrderStep::new(omega, zeta);
            let (mut position, mut velocity) = (0.0, 0.0);
            for step in 1..=STEPS {
                (position, velocity) = transition.advance(position, velocity, 1.0);
                let t = step as f64 * DT;
                let expected = if (zeta - 1.0).abs() < 1e-10 {
                    1.0 - (1.0 + omega * t) * (-omega * t).exp()
                } else if zeta < 1.0 {
                    let wd = omega * (1.0 - zeta * zeta).sqrt();
                    let a = zeta * omega;
                    1.0 - (-a * t).exp() * ((wd * t).cos() + a / wd * (wd * t).sin())
                } else {
                    let root = omega * (zeta * zeta - 1.0).sqrt();
                    let r1 = -zeta * omega + root;
                    let r2 = -zeta * omega - root;
                    1.0 + (r2 * (r1 * t).exp() - r1 * (r2 * t).exp()) / (r1 - r2)
                };
                assert!((position - expected).abs() < 1e-10);
                assert!(velocity.is_finite());
            }
        }
    }

    #[test]
    fn second_order_retains_command_limits_and_disturbance_timing() {
        let settings = Settings {
            plant_model: PlantModel::SecondOrder,
            kp: 0.0,
            ki: 0.0,
            kd: 0.0,
            disturbance: 1.5,
            output_limit: 0.1,
            ..Settings::default()
        };
        let data = simulate_response(settings).unwrap();
        assert!(
            data[..DISTURBANCE_STEP * ROW_SIZE]
                .chunks_exact(ROW_SIZE)
                .all(|row| row[2] == 0.0)
        );
        assert_eq!(data[DISTURBANCE_STEP * ROW_SIZE + 2], 0.0);
        assert!(data[(DISTURBANCE_STEP + 1) * ROW_SIZE + 2] > 0.0);
        let controlled = simulate_response(Settings {
            kp: 20.0,
            ki: 20.0,
            ..settings
        })
        .unwrap();
        assert!(controlled.chunks_exact(ROW_SIZE).all(|row| {
            row.iter().all(|value| value.is_finite()) && row[3].abs() <= settings.output_limit
        }));
    }

    #[test]
    fn controller_uses_exact_profiler_samples_and_keeps_reference_limits() {
        for target in [3.0, -3.0] {
            let settings = Settings {
                profile_enabled: true,
                target,
                max_velocity: 0.8,
                max_acceleration: 1.5,
                ..Settings::default()
            };
            let data = simulate_response(settings).unwrap();
            let mut profiler = TrapezoidalProfiler::new(TrapezoidalProfilerConfig {
                max_velocity: settings.max_velocity,
                max_acceleration: settings.max_acceleration,
            })
            .unwrap();
            profiler.reset(0.0, 0.0);
            for row in data.chunks_exact(ROW_SIZE).take(STEPS) {
                let r = profiler.update(target, DT);
                assert_eq!(
                    [row[1], row[4], row[5]],
                    [r.position, r.velocity, r.acceleration]
                );
                assert!(row[4].abs() <= settings.max_velocity + 1e-12);
                assert!(row[5].abs() <= settings.max_acceleration + 1e-12);
                assert!(row[3].abs() <= settings.output_limit);
            }
            assert!(data[1].abs() < target.abs());
            let last = &data[STEPS * ROW_SIZE..];
            let previous = &data[(STEPS - 1) * ROW_SIZE..STEPS * ROW_SIZE];
            assert_eq!(
                [last[1], last[3], last[4], last[5]],
                [previous[1], previous[3], previous[4], previous[5]]
            );
            assert_eq!(last[1], target);
            assert_eq!(last[4], 0.0);
        }
    }

    #[test]
    fn model_ff_uses_the_actual_profile_sample_and_total_command_bounds() {
        for plant in [PlantModel::FirstOrder, PlantModel::SecondOrder] {
            for target in [-1.0, 1.0] {
                let settings = Settings {
                    kp: 0.0,
                    ki: 0.0,
                    kd: 0.0,
                    plant_model: plant,
                    target,
                    profile_enabled: true,
                    feedforward_enabled: true,
                    output_limit: 0.4,
                    ..Settings::default()
                };
                let data = simulate_response(settings).unwrap();
                let mut clipped = false;
                for row in data.chunks_exact(ROW_SIZE) {
                    let [r, v, a] = [row[1], row[4], row[5]];
                    let expected = match plant {
                        PlantModel::FirstOrder => v * settings.plant_tau + r,
                        PlantModel::SecondOrder => {
                            (a + 2.0 * settings.plant_damping * settings.plant_omega * v
                                + settings.plant_omega * settings.plant_omega * r)
                                / (settings.plant_omega * settings.plant_omega)
                        }
                    };
                    assert!((row[6] - expected).abs() < 1e-12);
                    assert!((row[3] - expected.clamp(-0.4, 0.4)).abs() < 1e-12);
                    clipped |= expected.abs() > 0.4;
                }
                assert!(clipped);
                assert_eq!(data[STEPS * ROW_SIZE + 6], data[(STEPS - 1) * ROW_SIZE + 6]);
            }
        }
    }

    #[test]
    fn direct_ff_uses_scalar_target_without_step_derivatives() {
        let settings = Settings {
            kp: 0.0,
            ki: 0.0,
            kd: 0.0,
            target: -1.5,
            feedforward_enabled: true,
            ..Settings::default()
        };
        let data = simulate_response(settings).unwrap();
        for row in data.chunks_exact(ROW_SIZE) {
            assert_eq!(row[3], -1.5);
            assert_eq!(&row[4..7], &[0.0, 0.0, -1.5]);
        }
    }

    #[test]
    fn nominal_model_ff_improves_profile_tracking_in_representative_cases() {
        for plant_model in [PlantModel::FirstOrder, PlantModel::SecondOrder] {
            let settings = Settings {
                plant_model,
                profile_enabled: true,
                max_velocity: 0.5,
                max_acceleration: 1.0,
                output_limit: 20.0,
                ..Settings::default()
            };
            let feedback = simulate_response(settings).unwrap();
            let combined = simulate_response(Settings {
                feedforward_enabled: true,
                ..settings
            })
            .unwrap();
            let squared_error = |rows: &[f64]| {
                rows.chunks_exact(ROW_SIZE)
                    .take(STEPS)
                    .map(|r| (r[1] - r[2]).powi(2))
                    .sum::<f64>()
            };
            assert!(feedback.chunks_exact(ROW_SIZE).all(|r| r[6] == 0.0));
            assert!(squared_error(&combined) < squared_error(&feedback));
        }
    }

    #[test]
    fn direct_feedforward_slews_at_asymmetric_rates_and_then_amplitude_limit() {
        for (target, rate) in [(2.0_f64, 0.5), (-2.0, 1.5)] {
            let settings = Settings {
                kp: 0.0,
                ki: 0.0,
                kd: 0.0,
                target,
                feedforward_enabled: true,
                output_slew_enabled: true,
                rise_rate: 0.5,
                fall_rate: 1.5,
                output_limit: 1.2,
                ..Settings::default()
            };
            let data = simulate_response(settings).unwrap();
            for (i, row) in data.chunks_exact(ROW_SIZE).take(STEPS).enumerate() {
                let expected = target.signum() * (rate * (i + 1) as f64 * DT).min(1.2);
                assert!((row[3] - expected).abs() < 1e-12);
                assert_eq!(row[6], target);
            }
            assert_eq!(data[STEPS * ROW_SIZE + 3], data[(STEPS - 1) * ROW_SIZE + 3]);
        }
    }

    #[test]
    fn profile_feedback_feedforward_and_slew_compose_for_both_plants() {
        for plant_model in [PlantModel::FirstOrder, PlantModel::SecondOrder] {
            for target in [-2.0, 2.0] {
                let settings = Settings {
                    plant_model,
                    target,
                    profile_enabled: true,
                    feedforward_enabled: true,
                    output_slew_enabled: true,
                    rise_rate: 0.4,
                    fall_rate: 0.8,
                    ..Settings::default()
                };
                let data = simulate_response(settings).unwrap();
                let mut previous = 0.0;
                for row in data.chunks_exact(ROW_SIZE).take(STEPS) {
                    let rate = (row[3] - previous) / DT;
                    assert!(rate <= settings.rise_rate + 1e-10);
                    assert!(rate >= -settings.fall_rate - 1e-10);
                    assert!(row[3].abs() <= settings.output_limit);
                    previous = row[3];
                }
                assert!(data.chunks_exact(ROW_SIZE).any(|r| r[6] != 0.0));
                assert_ne!(
                    data,
                    simulate_response(Settings {
                        output_slew_enabled: false,
                        ..settings
                    })
                    .unwrap()
                );
            }
        }
        let frozen = simulate_response(Settings {
            output_slew_enabled: true,
            rise_rate: 0.0,
            fall_rate: 0.0,
            ..Settings::default()
        })
        .unwrap();
        assert!(frozen.chunks_exact(ROW_SIZE).all(|r| r[3] == 0.0));
    }

    #[test]
    fn separate_nominal_model_uses_its_own_coefficients_for_both_plants() {
        for plant_model in [PlantModel::FirstOrder, PlantModel::SecondOrder] {
            let settings = Settings {
                plant_model,
                plant_gain: 0.5,
                plant_tau: 1.5,
                plant_omega: 3.0,
                plant_damping: 0.7,
                separate_ff_model: true,
                ff_gain: 2.0,
                ff_tau: 0.5,
                ff_omega: 1.5,
                ff_damping: 0.2,
                kp: 0.0,
                ki: 0.0,
                kd: 0.0,
                output_limit: 20.0,
                profile_enabled: true,
                feedforward_enabled: true,
                ..Settings::default()
            };
            let data = simulate_response(settings).unwrap();
            for row in data.chunks_exact(ROW_SIZE) {
                let [r, v, a] = [row[1], row[4], row[5]];
                let expected = match plant_model {
                    PlantModel::FirstOrder => (r + 0.5 * v) / 2.0,
                    PlantModel::SecondOrder => (r + 0.4 / 1.5 * v + a / 2.25) / 2.0,
                };
                assert!((row[6] - expected).abs() < 1e-12);
                assert!((row[3] - expected).abs() < 1e-12);
            }
            let matched = simulate_response(Settings {
                separate_ff_model: false,
                ..settings
            })
            .unwrap();
            let explicit_match = simulate_response(Settings {
                ff_gain: settings.plant_gain,
                ff_tau: settings.plant_tau,
                ff_omega: settings.plant_omega,
                ff_damping: settings.plant_damping,
                ..settings
            })
            .unwrap();
            assert_eq!(matched, explicit_match);
            assert_ne!(data, matched);
            let feedback_only = Settings {
                feedforward_enabled: false,
                ..settings
            };
            assert_eq!(
                simulate_response(feedback_only).unwrap(),
                simulate_response(Settings {
                    separate_ff_model: false,
                    ..feedback_only
                })
                .unwrap()
            );
        }
    }

    #[test]
    fn gain_error_and_input_disturbance_leave_residual_error_without_feedback() {
        let settings = Settings {
            plant_gain: 0.5,
            separate_ff_model: true,
            ff_gain: 1.0,
            kp: 0.0,
            ki: 0.0,
            kd: 0.0,
            output_limit: 20.0,
            disturbance: 0.4,
            feedforward_enabled: true,
            ..Settings::default()
        };
        let mismatch = simulate_response(settings).unwrap();
        for row in mismatch.chunks_exact(ROW_SIZE) {
            let time = row[0];
            let expected =
                0.5 * (1.0 - (-time).exp()) + 0.2 * (1.0 - (-(time - 5.0).max(0.0)).exp());
            assert!((row[2] - expected).abs() < 1e-12);
            assert_eq!(row[6], 1.0);
        }
        let correct = simulate_response(Settings {
            separate_ff_model: false,
            disturbance: 0.0,
            ..settings
        })
        .unwrap();
        assert!((correct[STEPS * ROW_SIZE + 2] - 1.0).abs() < 0.001);
        assert_eq!(correct[6], 2.0);
        let compensated = simulate_response(Settings {
            kp: 2.0,
            ki: 1.0,
            ..settings
        })
        .unwrap();
        let final_error = |data: &[f64]| (1.0 - data[STEPS * ROW_SIZE + 2]).abs();
        assert!(final_error(&compensated) < final_error(&mismatch));
        assert!(final_error(&compensated) < 0.1);
    }

    #[test]
    fn rejects_nonfinite_or_invalid_settings() {
        for settings in [
            Settings {
                kp: f64::NAN,
                ..Settings::default()
            },
            Settings {
                beta: f64::NAN,
                ..Settings::default()
            },
            Settings {
                gamma: 1.1,
                ..Settings::default()
            },
            Settings {
                plant_gain: 0.0,
                ..Settings::default()
            },
            Settings {
                ff_gain: f64::NAN,
                ..Settings::default()
            },
            Settings {
                ff_omega: 0.0,
                ..Settings::default()
            },
            Settings {
                plant_tau: 0.0,
                ..Settings::default()
            },
            Settings {
                max_velocity: 0.0,
                ..Settings::default()
            },
            Settings {
                max_acceleration: f64::NAN,
                ..Settings::default()
            },
            Settings {
                plant_omega: 0.0,
                ..Settings::default()
            },
            Settings {
                plant_damping: -0.1,
                ..Settings::default()
            },
            Settings {
                output_limit: -1.0,
                ..Settings::default()
            },
            Settings {
                rise_rate: -1.0,
                ..Settings::default()
            },
            Settings {
                fall_rate: f64::NAN,
                ..Settings::default()
            },
        ] {
            assert!(simulate_response(settings).is_err());
        }
    }

    #[test]
    fn anti_windup_changes_saturated_integral_response() {
        let settings = Settings {
            kp: 3.0,
            ki: 5.0,
            kd: 0.0,
            output_limit: 0.7,
            disturbance: 0.7,
            ..Settings::default()
        };
        let protected = simulate_response(settings).unwrap();
        let unprotected = simulate_response(Settings {
            anti_windup: false,
            ..settings
        })
        .unwrap();
        assert_ne!(protected, unprotected);
    }
}
