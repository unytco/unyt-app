{
  description = "Flake for Holochain app development";

  inputs = {
    # holonix.inputs.kitsune2.url = "github:holochain/kitsune2?ref=v0.4.0-dev.7";
    holonix.url = "github:holochain/holonix?ref=main-0.7";

    # Its Rust toolchain built dnas/alliance/build-hashes, so a move changes the DNA hash.
    runtime-tauri.url = "github:holochain/runtime-tauri/v0.1.0";

    nixpkgs.follows = "holonix/nixpkgs";
    rust-overlay.follows = "holonix/rust-overlay";
    crane.follows = "holonix/crane";
    flake-parts.follows = "holonix/flake-parts";
    runtime-tauri.inputs.holonix.follows = "holonix";
  };

  outputs = inputs@{ flake-parts, ... }: flake-parts.lib.mkFlake { inherit inputs; } {
    systems = builtins.attrNames inputs.holonix.devShells;
    perSystem = { inputs', pkgs, ... }:
      let
        # Each shell builds on exactly one base shell, so exactly one Rust toolchain
        # is on PATH.
        mkAppShell = base: pkgs.mkShell {
          inputsFrom = [ base ];

          packages = (with inputs'.holonix.packages; [
            hc-scaffold
            hcterm
            hn-introspect
          ]) ++ (with pkgs; [
            nodejs_22
            binaryen
            cargo-nextest
            yarn
            go_1_25
            perl
          ]);

          shellHook = ''
            export PS1='\[\033[1;34m\][holonix:\w]\$\[\033[0m\] '
          '' + pkgs.lib.optionalString pkgs.stdenv.isLinux ''
            # The prebuilt @tauri-apps/cli binding links liblzma.so.5, and nix's loader searches no
            # system library path.
            export LD_LIBRARY_PATH="${pkgs.lib.makeLibraryPath [ pkgs.xz ]}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
          '';
        };
      in
      {
        formatter = pkgs.nixpkgs-fmt;

        # webkitgtk is marked broken on darwin, so tauriDev fails evaluation there.
        devShells.default = mkAppShell (
          if pkgs.stdenv.isLinux
          then inputs'.runtime-tauri.devShells.tauriDev
          else inputs'.holonix.devShells.default
        );

        devShells.androidDev = mkAppShell inputs'.runtime-tauri.devShells.tauriAndroidDev;
      };
  };
}
