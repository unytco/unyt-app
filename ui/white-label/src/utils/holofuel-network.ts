/** Whether a network is HoloFuel's, by the name it goes by. The HoloFuel logo and voucher
 * redemption both key on this. For vouchers the real gate is the voucher service, which refuses
 * a network whose DNA hash it does not know. */
export function isHoloFuelNetwork(displayName: string): boolean {
  return displayName.toLowerCase().includes("holo");
}
