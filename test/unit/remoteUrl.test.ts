import { describe, it, expect } from "vitest";
import { parseGitHubRemote } from "../../src/core/remoteUrl";

describe("remoteUrl (parseGitHubRemote)", () => {
  it("parses HTTPS URLs with and without .git and trailing slashes", () => {
    expect(parseGitHubRemote("https://github.com/advaetuc/GitFlux")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "https",
    });
    expect(parseGitHubRemote("https://github.com/advaetuc/GitFlux.git")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "https",
    });
    expect(parseGitHubRemote("https://github.com/advaetuc/GitFlux.git/")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "https",
    });
    expect(parseGitHubRemote("HTTPS://GITHUB.COM/advaetuc/GitFlux/")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "https",
    });
  });

  it("strips embedded credentials from HTTPS and SSH URLs", () => {
    expect(parseGitHubRemote("https://user:token@github.com/octocat/hello-world.git")).toEqual({
      owner: "octocat",
      name: "hello-world",
      protocol: "https",
    });
    expect(parseGitHubRemote("https://x-access-token@github.com/octocat/hello.world")).toEqual({
      owner: "octocat",
      name: "hello.world",
      protocol: "https",
    });
  });

  it("parses SCP-style and ssh:// GitHub URLs", () => {
    expect(parseGitHubRemote("git@github.com:advaetuc/GitFlux.git")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "ssh",
    });
    expect(parseGitHubRemote("git@GITHUB.COM:advaetuc/GitFlux")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "ssh",
    });
    expect(parseGitHubRemote("ssh://git@github.com/advaetuc/GitFlux.git")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "ssh",
    });
    expect(parseGitHubRemote("ssh://git@github.com:22/advaetuc/GitFlux.git/")).toEqual({
      owner: "advaetuc",
      name: "GitFlux",
      protocol: "ssh",
    });
  });

  it("returns undefined for non-github.com hosts and malformed inputs", () => {
    expect(parseGitHubRemote("")).toBeUndefined();
    expect(parseGitHubRemote("   ")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com/advaetuc/GitFlux extra")).toBeUndefined();
    expect(parseGitHubRemote("https://gitlab.com/advaetuc/GitFlux.git")).toBeUndefined();
    expect(parseGitHubRemote("https://github.enterprise.com/advaetuc/GitFlux.git")).toBeUndefined();
    expect(parseGitHubRemote("git@bitbucket.org:advaetuc/GitFlux.git")).toBeUndefined();
    expect(parseGitHubRemote("http://github.com/advaetuc/GitFlux.git")).toBeUndefined();
    expect(parseGitHubRemote("git://github.com/advaetuc/GitFlux.git")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com/only-owner")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com/a/b/c")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com/../repo")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com/owner/.")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com")).toBeUndefined();
    expect(parseGitHubRemote("https://user@/a/b")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com:abc/a/b")).toBeUndefined();
    expect(parseGitHubRemote(":a/b")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com/a/b?foo=1")).toBeUndefined();
    expect(parseGitHubRemote("https://github.com//repo")).toBeUndefined();
    expect(parseGitHubRemote("git@github.com:only-owner")).toBeUndefined();
  });
});
