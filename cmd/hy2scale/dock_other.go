//go:build !darwin

package main

func setDockShown(bool) {}

func quitForSession() bool { return true }
