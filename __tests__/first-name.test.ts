import { describe, expect, it } from "vitest";
import { applyFirstName, firstNameOf } from "../lib/tracking/message";

describe("first name in messages", () => {
  it("takes the first word of a display name and fixes all-lower or all-upper case", () => {
    expect(firstNameOf("lucas toledo")).toBe("Lucas");
    expect(firstNameOf("JOÃO SILVA")).toBe("João");
    expect(firstNameOf("McKenzie Ross")).toBe("McKenzie");
  });

  it("refuses what is not a name", () => {
    expect(firstNameOf(null)).toBeNull();
    expect(firstNameOf("")).toBeNull();
    expect(firstNameOf("lucas_123")).toBeNull();
    expect(firstNameOf("🇧🇷 Lucas")).toBeNull();
    expect(firstNameOf("L")).toBeNull();
  });

  it("fills the token, or removes it with the comma so the sentence still reads", () => {
    expect(applyFirstName("Oi, {first_name}! Tudo bem?", "Lucas")).toBe("Oi, Lucas! Tudo bem?");
    expect(applyFirstName("Oi, {first_name}! Tudo bem?", null)).toBe("Oi! Tudo bem?");
    expect(applyFirstName("Oi {first_name}, tudo bem?", null)).toBe("Oi, tudo bem?");
    expect(applyFirstName("{first_name}, toque abaixo.", null)).toBe("toque abaixo.");
    expect(applyFirstName("Sem nome aqui.", "Lucas")).toBe("Sem nome aqui.");
  });
});
