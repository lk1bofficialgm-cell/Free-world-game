// Six fictional cars (no real brands). Stats are 0..1 design values that
// vehicle.js turns into physical numbers; tuning sliders nudge them ±15%.

export const CARS = [
  {
    id: 'sprig', name: 'Sprig 3', cls: 'Hatchback',
    speed: 0.42, accel: 0.45, grip: 0.62, mass: 1050,
    dims: { w: 1.68, h: 1.46, l: 3.9, cabin: 0.62 },
    color: '#4fc3f7',
  },
  {
    id: 'harbor', name: 'Harbor LX', cls: 'Sedan',
    speed: 0.52, accel: 0.5, grip: 0.6, mass: 1400,
    dims: { w: 1.82, h: 1.44, l: 4.7, cabin: 0.58 },
    color: '#b0bec5',
  },
  {
    id: 'mule', name: 'Mule 2500', cls: 'Pickup',
    speed: 0.48, accel: 0.52, grip: 0.5, mass: 2200,
    dims: { w: 2.0, h: 1.85, l: 5.5, cabin: 0.4, pickup: true },
    color: '#8d6e63',
  },
  {
    id: 'rumbler', name: 'Rumbler V8', cls: 'Muscle',
    speed: 0.78, accel: 0.8, grip: 0.48, mass: 1650,
    dims: { w: 1.9, h: 1.35, l: 4.8, cabin: 0.5 },
    color: '#ef5350',
  },
  {
    id: 'comet', name: 'Comet GT-R', cls: 'Supercar',
    speed: 1.0, accel: 1.0, grip: 0.85, mass: 1350,
    dims: { w: 1.95, h: 1.14, l: 4.5, cabin: 0.46 },
    color: '#ffee58',
  },
  {
    id: 'bighorn', name: 'Bighorn 4x4', cls: 'Off-roader',
    speed: 0.5, accel: 0.55, grip: 0.55, mass: 2050, offroad: true,
    dims: { w: 1.95, h: 1.95, l: 4.6, cabin: 0.55, lift: 0.35 },
    color: '#66bb6a',
  },
];

export const PAINTS = [
  '#e53935', '#fb8c00', '#fdd835', '#43a047', '#00acc1',
  '#1e88e5', '#5e35b1', '#d81b60', '#eceff1', '#37474f', '#111418', '#8d6e63',
];
