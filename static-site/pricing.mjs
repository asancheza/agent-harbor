export const rates = Object.freeze({
  agent37Cpu: 0.0011,
  agent37Memory: 0.00096,
  agent37Disk: 0.00011,
  e2bCpu: 0.000014 * 3600,
  e2bMemory: 0.0000045 * 3600,
  daytonaCpu: 0.0504,
  daytonaMemory: 0.0162,
});

export function estimate({ hoursPerDay, sessionsPerDay, instances }) {
  if (!Number.isFinite(hoursPerDay) || hoursPerDay < 0 || hoursPerDay > 24 ||
      !Number.isInteger(sessionsPerDay) || sessionsPerDay < 1 || sessionsPerDay > 24 ||
      !Number.isInteger(instances) || instances < 1 || instances > 1000) {
    throw new RangeError("Usa de 0 a 24 horas, de 1 a 24 sesiones y de 1 a 1000 entornos.");
  }
  const monthHours = 730;
  const minutesPerDay = hoursPerDay === 0 ? 0 : Math.min(1440,
    sessionsPerDay * (Math.ceil(hoursPerDay * 60 / sessionsPerDay) + 5));
  const runningHours = minutesPerDay / 60 * monthHours / 24;
  const computeRate = 2 * rates.agent37Cpu + 4 * rates.agent37Memory;
  const disk = 4 * rates.agent37Disk * monthHours;
  const alwaysOn = (computeRate * monthHours + disk) * instances;
  const onDemand = (computeRate * runningHours + disk) * instances;
  return {
    runningHours, disk, instances, alwaysOn, onDemand,
    saved: alwaysOn - onDemand,
    savingsPercent: (alwaysOn - onDemand) / alwaysOn * 100,
    provisionedCpuHours: 2 * runningHours * instances,
    alwaysOnCpuHours: 2 * monthHours * instances,
    references: {
      harbor: onDemand / instances,
      agent37: onDemand / instances,
      e2b: (2 * rates.e2bCpu + 4 * rates.e2bMemory) * runningHours,
      daytona: (2 * rates.daytonaCpu + 4 * rates.daytonaMemory) * runningHours,
    },
  };
}
