//! Sampled-data plants driven by the published pidstack controller.
//! This simulation is educational and is not a physical actuator interface.

use pidstack::{
    AntiWindup, Controller, ControllerConfig, PidConfig, ProfileReference, Range,
    TrapezoidalProfiler, TrapezoidalProfilerConfig,
};
use wasm_bindgen::prelude::*;

const DT: f64 = 0.02;
const STEPS: usize = 500;
const DISTURBANCE_STEP: usize = 250;
const ROW_SIZE: usize = 6;

/// Supported unit-static-gain educational plant models.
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
    pub max_velocity: f64,
    pub max_acceleration: f64,
    pub output_limit: f64,
    pub plant_model: PlantModel,
    pub plant_tau: f64,
    pub plant_omega: f64,
    pub plant_damping: f64,
    pub disturbance: f64,
    pub anti_windup: bool,
    pub derivative_on_measurement: bool,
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
            max_velocity: 1.0,
            max_acceleration: 2.0,
            output_limit: 2.0,
            plant_model: PlantModel::FirstOrder,
            plant_tau: 1.0,
            plant_omega: 2.0,
            plant_damping: 0.3,
            disturbance: 0.0,
            anti_windup: true,
            derivative_on_measurement: true,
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
    fn validate(self) -> Result<(), &'static str> {
        let ranges = [
            (self.kp, 0.0, 20.0),
            (self.ki, 0.0, 20.0),
            (self.kd, 0.0, 5.0),
            (self.tau_d, 0.0, 1.0),
            (self.target, -5.0, 5.0),
            (self.max_velocity, 0.1, 5.0),
            (self.max_acceleration, 0.1, 10.0),
            (self.output_limit, 0.05, 20.0),
            (self.plant_tau, 0.05, 5.0),
            (self.plant_omega, 0.25, 12.0),
            (self.plant_damping, 0.0, 2.0),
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

/// Rows [time, applied reference position, measured response, held command,
/// reference velocity, reference acceleration].
/// At each interval start the Controller advances its reference by DT, then
/// applies that sample for the following held-command interval. The final row
/// repeats the last applied reference and command without another update.
/// Direct mode uses zero placeholders for reference velocity and acceleration.
pub fn simulate_response(settings: Settings) -> Result<Vec<f64>, &'static str> {
    settings.validate()?;
    let config = ControllerConfig {
        pid: PidConfig {
            kp: settings.kp,
            ki: settings.ki,
            kd: settings.kd,
            gamma: if settings.derivative_on_measurement {
                0.0
            } else {
                1.0
            },
            tau_d: settings.tau_d,
            ..PidConfig::default()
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
    if settings.profile_enabled {
        let profiler = TrapezoidalProfiler::new(TrapezoidalProfilerConfig {
            max_velocity: settings.max_velocity,
            max_acceleration: settings.max_acceleration,
        })
        .map_err(|_| "Invalid motion profile")?;
        let mut controller = builder
            .profiler(profiler)
            .build()
            .map_err(|_| "Invalid PID configuration")?;
        controller.reset(0.0, 0.0, 0.0);
        controller.set_target(settings.target);
        simulate_plant(settings, |y| {
            let command = controller.update(y, DT);
            (controller.profiler().reference(), command)
        })
    } else {
        let mut controller = builder.build().map_err(|_| "Invalid PID configuration")?;
        controller.reset(0.0, 0.0, 0.0);
        controller.set_target(settings.target);
        simulate_plant(settings, |y| {
            let command = controller.update(y, DT);
            (
                ProfileReference {
                    position: settings.target,
                    velocity: 0.0,
                    acceleration: 0.0,
                },
                command,
            )
        })
    }
}

fn simulate_plant(
    settings: Settings,
    mut update: impl FnMut(f64) -> (ProfileReference<f64>, f64),
) -> Result<Vec<f64>, &'static str> {
    // Exact zero-order-hold transitions for both plants.
    let alpha = -(-DT / settings.plant_tau).exp_m1();
    let second = SecondOrderStep::new(settings.plant_omega, settings.plant_damping);
    let mut y = 0.0;
    let mut velocity = 0.0;
    let mut samples = Vec::with_capacity((STEPS + 1) * ROW_SIZE);
    let mut command = 0.0;
    let mut reference = ProfileReference::default();
    for step in 0..STEPS {
        let t = step as f64 * DT;
        (reference, command) = update(y);
        samples.extend_from_slice(&[
            t,
            reference.position,
            y,
            command,
            reference.velocity,
            reference.acceleration,
        ]);
        let disturbance = if step >= DISTURBANCE_STEP {
            settings.disturbance
        } else {
            0.0
        };
        match settings.plant_model {
            PlantModel::FirstOrder => y += alpha * (command + disturbance - y),
            PlantModel::SecondOrder => {
                (y, velocity) = second.advance(y, velocity, command + disturbance);
            }
        }
        if !y.is_finite() || !velocity.is_finite() || !command.is_finite() {
            return Err("The simulation exceeded the representable range.");
        }
    }
    samples.extend_from_slice(&[
        STEPS as f64 * DT,
        reference.position,
        y,
        command,
        reference.velocity,
        reference.acceleration,
    ]);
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
            assert_eq!(&row[4..], &[0.0, 0.0]);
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
    fn rejects_nonfinite_or_invalid_settings() {
        for settings in [
            Settings {
                kp: f64::NAN,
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
